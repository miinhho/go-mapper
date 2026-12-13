import type { Socket } from "node:net";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../contract.js";
import type { WorkerClient } from "./worker-process.js";

interface Memory {
  write(offset: number, data: Uint8Array): void;
  read(offset: number, length: number): Buffer;
}

const headerSize = 16;
const maxPayload = 1 << 20;
const stride = headerSize + maxPayload;
const slotCount = 16;
const maxQueuedCalls = 256;
const maxQueuedBytes = 16 << 20;

interface Call {
  id: number;
  method: number;
  slot?: number;
  reply: PromiseWithResolvers<Buffer>;
}

export function sharedClient(
  module: WorkerModule,
  memory: Memory,
  socket: Socket,
  onFailure: (error: Error) => void,
): WorkerClient {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  if (!service || service.methods.length !== module.signatures.length) {
    throw new Error("Inconsistent Go worker service");
  }

  const methods = new Map(module.signatures.map(({ name }, index) => [name, index]));
  const free = Array.from({ length: slotCount }, (_, i) => slotCount - i - 1);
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
    while (free.length && waiting.size) {
      const [call, body] = waiting.entries().next().value!;
      waiting.delete(call);
      queuedBytes -= body.length;
      const slot = free.pop()!;
      call.slot = slot;
      active.set(slot, call);

      // Publish the slot only after both writes. It belongs to Go until its acknowledgement.
      const header = Buffer.alloc(headerSize);
      header.writeUInt32LE(call.id);
      header.writeUInt32LE(call.method, 4);
      header.writeUInt32LE(body.length, 8);
      memory.write(slot * stride, header);
      memory.write(slot * stride + headerSize, body);
      socket.write(Buffer.from([slot]));
    }
  }

  function cancel(call: Call, signal: AbortSignal) {
    const body = waiting.get(call);
    if (body) {
      waiting.delete(call);
      queuedBytes -= body.length;
    } else if (call.slot !== undefined && active.get(call.slot) === call) {
      const cancel = Buffer.alloc(5);
      cancel[0] = 0x80 | call.slot;
      cancel.writeUInt32LE(call.id, 1);
      try {
        socket.write(cancel);
      } catch (error) {
        fail(error);
      }
    }
    call.reply.reject(signal.reason);
  }

  function complete(slot: number) {
    const call = active.get(slot);
    if (!call) {
      throw new Error("Unexpected shared worker slot");
    }
    const offset = slot * stride;
    const header = memory.read(offset, headerSize);
    const status = header.readUInt32LE(4);
    const size = header.readUInt32LE(8);
    if (header.readUInt32LE() !== call.id || status > 1 || size > maxPayload || header.readUInt32LE(12)) {
      throw new Error("Invalid shared worker response");
    }

    // read() returns an owned copy. No result aliases a subsequently reused slot.
    const body = memory.read(offset + headerSize, size);
    active.delete(slot);
    free.push(slot);
    if (status === 1) {
      call.reply.reject(new Error(body.toString("utf8")));
    } else {
      call.reply.resolve(body);
    }
  }

  socket.on("error", fail);
  socket.once("close", () => fail(new Error("Shared worker channel closed")));
  socket.on("data", (slots: Buffer) => {
    if (failure) {
      return;
    }
    try {
      for (const slot of slots) {
        complete(slot);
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

    sequence = (sequence + 1) >>> 0 || 1;
    const call: Call = { id: sequence, method: index, reply: Promise.withResolvers<Buffer>() };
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
