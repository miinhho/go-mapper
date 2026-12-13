import type { Socket } from "node:net";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../contract.js";
import type { WorkerClient } from "./worker-process.js";

interface Queue {
  send(id: number, code: number, data: Uint8Array): void;
  receive(): { id: number; code: number; data: Buffer };
}

const maxPayload = 1 << 20;
const maxActive = 16;
const maxQueuedCalls = 256;
const maxQueuedBytes = 16 << 20;
const ready = Buffer.of(0);

interface Call {
  id: number;
  method: number;
  reply: PromiseWithResolvers<Buffer>;
}

export function sharedClient(
  module: WorkerModule,
  queue: Queue,
  socket: Socket,
  onFailure: (error: Error) => void,
): WorkerClient {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  if (!service || service.methods.length !== module.signatures.length) {
    throw new Error("Inconsistent Go worker service");
  }

  const methods = new Map(module.signatures.map(({ name }, index) => [name, index]));
  const active = new Map<number, Call>();
  const waiting = new Map<Call, Uint8Array>();
  let queuedBytes = 0;
  let sequence = 0;
  let live = 0;
  let failure: Error | undefined;

  function fail(cause: unknown) {
    if (failure) {
      return;
    }
    failure = cause instanceof Error ? cause : new Error("Shared worker failed", { cause });
    for (const call of [...active.values(), ...waiting.keys()]) {
      call.reply.reject(failure);
    }
    active.clear();
    waiting.clear();
    socket.destroy();
    onFailure(failure);
  }

  function dispatch() {
    while (active.size < maxActive && waiting.size) {
      const [call, body] = waiting.entries().next().value!;
      waiting.delete(call);
      queuedBytes -= body.length;
      do {
        sequence = (sequence + 1) >>> 0 || 1;
      } while (active.has(sequence));
      call.id = sequence;
      active.set(call.id, call);
      queue.send(call.id, call.method, body);
      socket.write(ready);
    }
  }

  function cancel(call: Call, signal: AbortSignal) {
    const body = waiting.get(call);
    if (body) {
      waiting.delete(call);
      queuedBytes -= body.length;
    } else if (active.get(call.id) === call) {
      // Keep the ID and its capacity reserved until the worker acknowledges completion.
      const cancel = Buffer.alloc(5);
      cancel[0] = 0x80;
      cancel.writeUInt32LE(call.id, 1);
      try {
        socket.write(cancel);
      } catch (error) {
        fail(error);
      }
    }
    call.reply.reject(signal.reason);
  }

  function complete() {
    const { id, code, data } = queue.receive();
    const call = active.get(id);
    if (!call || (code !== 0 && code !== 1)) {
      throw new Error("Invalid shared worker response");
    }

    active.delete(id);
    if (code === 1) {
      call.reply.reject(new Error(data.toString("utf8")));
    } else {
      call.reply.resolve(data);
    }
  }

  socket.on("error", fail);
  socket.once("close", () => fail(new Error("Shared worker channel closed")));
  socket.on("data", (notifications: Buffer) => {
    if (failure) {
      return;
    }
    try {
      for (const notification of notifications) {
        if (notification !== 0) {
          throw new Error("Invalid shared worker notification");
        }
        complete();
      }
      dispatch();
    } catch (error) {
      fail(error);
    }
  });
  socket.unref();
  socket.resume();

  return async (name, input, signal) => {
    signal.throwIfAborted();
    if (failure) {
      throw failure;
    }
    const index = methods.get(name);
    if (index === undefined) {
      throw new Error("Missing unary Go method " + name);
    }

    const method = service.methods[index];
    const payload = toBinary(method.input, create(method.input, input));
    if (payload.length > maxPayload) {
      throw new RangeError("Shared worker request exceeds 1 MiB");
    }
    if (waiting.size >= maxQueuedCalls || queuedBytes + payload.length > maxQueuedBytes) {
      throw new Error("Shared worker queue full");
    }

    const call: Call = { id: 0, method: index, reply: Promise.withResolvers<Buffer>() };
    const abort = () => cancel(call, signal);
    signal.addEventListener("abort", abort, { once: true });
    if (++live === 1) {
      socket.ref();
    }
    waiting.set(call, payload);
    queuedBytes += payload.length;
    try {
      dispatch();
    } catch (error) {
      fail(error);
    }

    try {
      const message = fromBinary(method.output, await call.reply.promise);
      return Object.hasOwn(message, "value") ? (message as Record<string, unknown>).value : undefined;
    } finally {
      signal.removeEventListener("abort", abort);
      if (--live === 0) {
        socket.unref();
      }
    }
  };
}
