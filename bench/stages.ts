import assert from "node:assert/strict";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../packages/go-content-mapper/dist/contract.js";
import { compileSignature } from "../packages/go-content-mapper/dist/types/compile.js";
import { protobufClient } from "../packages/go-content-mapper/dist/runtime/client.js";
import { invokeWorker, startWorker } from "../packages/go-content-mapper/dist/runtime/worker-process.js";
import type { Report } from "./report.ts";

export async function stages(
  binary: string,
  module: WorkerModule,
  { warmup, rounds }: { warmup: number; rounds: number },
) {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  assert.ok(service);
  const index = module.signatures.findIndex((s) => s.name === "Add");
  assert.ok(index >= 0);
  const method = service.methods[index];
  const args = { arg0: 10, arg1: 20 };
  const encode = () => toBinary(method.input, create(method.input, args));
  const body = encode();
  const expected = toBinary(method.output, create(method.output, { value: 30 }));
  const decode = () => fromBinary(method.output, expected);
  assert.equal(Reflect.get(decode(), "value"), 30);
  const samples: Report["samples"] = {};

  // Count only explicit ownership transfers for a successful single send.
  // Request: JS -> pending -> loan. Go marshals into the response loan.
  // Node owns the dispatcher's copy. Hosts rejecting external buffers copy again.
  // These estimates exclude codec allocations and error replies.
  function recordCopies(name: string, request: number, reply: number) {
    samples[name + ".request.bytes"] = [request];
    samples[name + ".response.bytes"] = [reply];
    samples[name + ".estimatedNativeCopy.bytes"] = [2 * request + reply];
    samples[name + ".estimatedFallbackCopy.bytes"] = [2 * request + 2 * reply];
  }

  const echo = module.signatures.findIndex((s) => s.name === "EchoBytes");
  assert.ok(echo >= 0 && module.rules);
  const codec = compileSignature(module.signatures[echo], module.rules);
  const bytes = new Uint8Array(64 * 1024).fill(42);
  const echoMethod = service.methods[echo];
  const echoBody = toBinary(echoMethod.input, create(echoMethod.input, codec.encode([bytes])));

  // Replay identical request bytes through the same session and deadlines.
  // Both paths include native scheduling, protobuf decoding and Go execution.
  const worker = await startWorker(
    binary,
    (native) => {
      const client = protobufClient(module, native);
      return async (name, input, signal) => {
        if (name === "protobufClient") {
          return client("Add", input, signal);
        }

        signal.throwIfAborted();
        const pending = name === "EchoBytes" ? native.send(echo, echoBody) : native.send(index, body);
        const cancel = () => native.cancel(pending);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const response = await pending;
          if (response.code !== 0) {
            throw new Error(response.data.toString());
          }
          return response.data;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      };
    },
    () => {},
  );

  try {
    const reply = await invokeWorker(worker, "EchoBytes", {});
    assert.ok(Buffer.isBuffer(reply));
    const message = fromBinary(echoMethod.output, reply);
    const result = codec.decode(Reflect.get(message, "value"));
    assert.ok(result instanceof Uint8Array);
    assert.ok(Buffer.compare(result, bytes) === 0);
    recordCopies("stage.bytes64KiB", echoBody.length, reply.length);
    recordCopies("stage.add", body.length, expected.length);

    const paths = ["nativeReplay", "protobufClient"];
    for (let i = -warmup; i < rounds; i++) {
      for (let offset = 0; offset < paths.length; offset++) {
        const path = paths[(i + warmup + offset) % paths.length];
        const start = process.hrtime.bigint();
        const result = await invokeWorker(worker, path, args);
        const ns = Number(process.hrtime.bigint() - start);
        const raw = path !== "protobufClient";
        if (raw) {
          assert.deepEqual(result, Buffer.from(expected));
        } else {
          assert.equal(result, 30);
        }
        if (i >= 0) {
          const key = "stage." + path + ".ns";
          (samples[key] ??= []).push(ns);
        }
      }
    }
  } finally {
    await worker.stop();
  }

  for (const [name, op] of [
    ["requestEncode", encode],
    ["responseDecode", decode],
  ] as const) {
    const times: number[] = [];
    for (let i = -warmup; i < rounds; i++) {
      const start = process.hrtime.bigint();
      for (let j = 0; j < 1000; j++) {
        op();
      }
      const elapsed = Number(process.hrtime.bigint() - start);
      if (i >= 0) {
        times.push(elapsed / 1000);
      }
    }
    samples["stage." + name + ".ns"] = times;
  }
  return samples;
}
