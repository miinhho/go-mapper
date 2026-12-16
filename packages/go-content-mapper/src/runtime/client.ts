import { bindOperations, reverse, type Scope } from "./operations.js";
import { options } from "./options.js";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema, file_google_protobuf_struct } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../contract.js";
import type { NativeClient } from "../platform/binding.js";
import type { WorkerClient, WorkerSession } from "./worker-process.js";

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
  return async (name, input, signal, scope) => {
    signal.throwIfAborted();
    const index = methods.get(name);
    if (index === undefined) {
      throw new Error("Missing Go export " + name);
    }

    const method = service.methods[index];
    const bindings = scope && bindOperations(native, module, index, method, scope, signal);
    let success = false;
    try {
      const request = toBinary(
        method.input,
        create(method.input, bindings ? { ...input, targets: bindings.ids } : input),
      );
      signal.throwIfAborted();
      const pending =
        reverse.getStore() === native
          ? native.send(offset + index, request, true)
          : native.send(offset + index, request);
      const cancel = () => native.cancel(pending);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) {
        cancel();
      }
      try {
        const { code, data } = await pending;
        signal.throwIfAborted();
        if (code !== 0) {
          throw new Error(data.toString());
        }
        const message = fromBinary(method.output, data, readOptions) as Record<string, unknown>;
        success = true;
        return Object.hasOwn(message, "value") ? message.value : undefined;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    } finally {
      bindings?.release(success);
    }
  };
}

interface Consumer {
  outputs: Scope["outputs"];
  targets: Scope["targets"];
  subscription?: AbortSignal;
  args: readonly unknown[];
  yieldItem?: (item: unknown) => Promise<void>;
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
  const settings = options.getStore();
  const callTimeout = settings?.timeout?.call ?? session.callTimeoutMs;
  const streamTimeout = settings?.timeout?.stream ?? session.streamTimeoutMs ?? callTimeout;
  const deadline = new AbortController();
  const signals = [session.signal, deadline.signal];
  if (settings?.signal) {
    signals.push(settings.signal);
  }
  if (consumer?.subscription) {
    signals.push(consumer.subscription);
  }
  const signal = AbortSignal.any(signals);
  const timeout = () =>
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  const interval = consumer ? streamTimeout : callTimeout;
  const timer = interval === false ? undefined : setTimeout(timeout, interval).unref();
  try {
    signal.throwIfAborted();
    return await session.send(
      name,
      args,
      signal,
      consumer && {
        outputs: consumer.outputs,
        targets: consumer.targets,
        args: consumer.args,
        worker: session.signal,
        stop: session.stop,
        yieldItem: consumer.yieldItem,
        timeout: streamTimeout,
        abort: (error) => deadline.abort(error),
        refresh: () => {
          timer?.refresh();
        },
      },
    );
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
