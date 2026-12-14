import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../contract.js";
import type { NativeClient } from "../platform/binding.js";
import type { WorkerClient, WorkerSession } from "./worker-process.js";

export function protobufClient(module: WorkerModule, native: NativeClient, offset = 0): WorkerClient {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  if (!service || service.methods.length !== module.signatures.length) {
    throw new Error("Inconsistent Go worker service");
  }

  // The mapper emits a flat, acyclic descriptor graph. Each level consumes
  // a distinct message, including entry wrappers for maps and nullable items.
  const readOptions = { recursionLimit: descriptor.messageType.length };
  const methods = new Map(module.signatures.map(({ name }, index) => [name, index]));
  return async (name, input, signal) => {
    signal.throwIfAborted();
    const index = methods.get(name);
    if (index === undefined) {
      throw new Error("Missing Go export " + name);
    }

    const method = service.methods[index];
    const request = toBinary(method.input, create(method.input, input));
    // Descriptors are local to the package. Only the native dispatch table is shared.
    const pending = native.send(offset + index, request);
    const cancel = () => native.cancel(pending);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const { code, data } = await pending;
      if (code !== 0) {
        throw new Error(data.toString());
      }

      const message = fromBinary(method.output, data, readOptions);
      return Object.hasOwn(message, "value") ? (message as Record<string, unknown>).value : undefined;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };
}

export async function invokeWorker(
  session: WorkerSession,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  // AbortSignal.timeout() leaves a timer per completed RPC until its deadline.
  const deadline = new AbortController();
  const signal = AbortSignal.any([session.signal, deadline.signal]);
  const timer = setTimeout(() => {
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  }, session.callTimeoutMs).unref();

  try {
    return await session.send(name, args, signal);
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
