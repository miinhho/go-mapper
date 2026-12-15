import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema, file_google_protobuf_struct } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../contract.js";
import type { NativeClient } from "../platform/binding.js";
import type { WorkerClient, WorkerSession } from "./worker-process.js";

const Reply = { complete: 0, item: 2 } as const;

export function protobufClient(module: WorkerModule, native: NativeClient, offset = 0): WorkerClient {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, (name) =>
    name === file_google_protobuf_struct.proto.name ? file_google_protobuf_struct : undefined,
  ).getService("gomapper.Worker");
  if (!service || service.methods.length !== module.signatures.length) {
    throw new Error("Inconsistent Go worker service");
  }

  // A dynamic object adds a Value, Struct and map entry at each level.
  // Allow the response and tuple envelopes outside the nesting budget.
  const readOptions = { recursionLimit: 3 * module.rules.maxDepth + 2 };
  const methods = new Map(module.signatures.map(({ name }, index) => [name, index]));
  return async (name, input, signal, onItem) => {
    signal.throwIfAborted();
    const index = methods.get(name);
    if (index === undefined) {
      throw new Error("Missing Go export " + name);
    }

    const method = service.methods[index];
    const request = toBinary(method.input, create(method.input, input));
    // Descriptors are local to the package. Only the native dispatch table is shared.
    const token = onItem && {};
    let pending = token
      ? native.stream(offset + index, request, token)
      : native.send(offset + index, request);
    const cancel = () => native.cancel(token ?? pending);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      for (;;) {
        const { code, data } = await pending;
        signal.throwIfAborted();
        if (code !== Reply.complete && code !== Reply.item) {
          throw new Error(data.toString());
        }

        const message = fromBinary(method.output, data, readOptions) as Record<string, unknown>;
        if (code === Reply.complete) {
          return Object.hasOwn(message, "value") ? message.value : undefined;
        }
        if (!onItem || !token) {
          throw new Error("Unexpected stream item for " + name);
        }
        const output = message.output as { case?: string; value?: unknown } | undefined;
        if (!output?.case) {
          throw new Error("Missing stream output for " + name);
        }
        await onItem(output.case, output.value);
        signal.throwIfAborted();
        pending = native.next(token);
      }
    } catch (error) {
      if (token && !signal.aborted) {
        cancel();
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
}

interface Consumer {
  outputs: ReadonlyMap<string, { iterator: boolean; accept(item: unknown): unknown }>;
  // An event subscription can wait indefinitely while next() is pending.
  subscription?: AbortSignal;
}

export async function withAbort<T>(signal: AbortSignal, run: () => T | Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const canceled = Promise.withResolvers<never>();
  const cancel = () => canceled.reject(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([
      canceled.promise,
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return run();
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function invokeWorker(
  session: WorkerSession,
  name: string,
  args: Record<string, unknown>,
  consumer?: Consumer,
): Promise<unknown> {
  // AbortSignal.timeout() leaves a timer per completed RPC until its deadline.
  const deadline = new AbortController();
  const signals = [session.signal, deadline.signal];
  if (consumer?.subscription) {
    signals.push(consumer.subscription);
  }
  const signal = AbortSignal.any(signals);
  const timeout = () =>
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  let timer = consumer?.subscription ? undefined : setTimeout(timeout, session.callTimeoutMs).unref();

  const onItem =
    consumer &&
    (async (key: string, item: unknown) => {
      const output = consumer.outputs.get(key);
      if (!output) {
        throw new Error("Unknown stream output " + key + " for " + name);
      }
      timer ??= setTimeout(timeout, session.callTimeoutMs).unref();
      timer.refresh();
      if (!output.iterator) {
        timer.ref();
      }
      try {
        await withAbort(signal, () => output.accept(item));
      } catch (error) {
        // Callback errors can also have a code. Only transport errors retire a worker.
        deadline.abort(error);
        throw error;
      }
      if (consumer.subscription) {
        clearTimeout(timer);
        timer = undefined;
      } else {
        timer.refresh().unref();
      }
    });
  try {
    return await session.send(name, args, signal, onItem);
  } catch (error) {
    signal.throwIfAborted();
    // A failed event listener can close an idle client before its next call.
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "GM_DISCONNECTED" || error.code === "GM_CLOSED")
    ) {
      await session.stop();
    }

    throw session.signal.aborted ? session.signal.reason : error;
  } finally {
    clearTimeout(timer);
  }
}
