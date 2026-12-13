import assert from "node:assert/strict";
import { request, type Agent } from "node:http";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import { FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import type { WorkerModule } from "../packages/go-content-mapper/dist/contract.js";
import { connectClient } from "../packages/go-content-mapper/dist/runtime/connect-client.js";
import { startWorker } from "../packages/go-content-mapper/dist/runtime/worker-process.js";
import type { Report } from "./report.ts";

// Replay a pre-encoded Connect request against the same server and keep-alive agent.
function replay(url: URL, agent: Agent, authorization: string, body: Uint8Array, signal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const req = request(
      url,
      {
        agent,
        signal,
        method: "POST",
        headers: {
          authorization,
          "Content-Type": "application/proto",
          "Connect-Protocol-Version": "1",
          "Content-Length": body.length,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          if (response.statusCode !== 200) {
            reject(new Error("Replay returned HTTP " + response.statusCode));
            return;
          }
          resolve(Buffer.concat(chunks));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export async function stages(
  binary: string,
  module: WorkerModule,
  { warmup, rounds }: { warmup: number; rounds: number },
) {
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  assert.ok(service);
  const method = service.methods[module.signatures.findIndex((s) => s.name === "Add")];
  const args = { arg0: 10, arg1: 20 };
  const encode = () => toBinary(method.input, create(method.input, args));
  const body = encode();
  const expected = toBinary(method.output, create(method.output, { value: 30 }));
  const decode = () => fromBinary(method.output, expected);
  assert.equal(Reflect.get(decode(), "value"), 30);
  const samples: Report["samples"] = {};

  const worker = await startWorker(
    binary,
    async (base, agent, authorization) => {
      const client = await connectClient(module, base, agent, authorization);
      const url = new URL("/" + service.typeName + "/" + method.name, base);
      return (name, input, signal) =>
        name === "replay" ? replay(url, agent, authorization, body, signal) : client(name, input, signal);
    },
    () => {},
  );

  try {
    const paths = ["replay", "Add"];
    for (let i = -warmup; i < rounds; i++) {
      paths.reverse();
      for (const path of paths) {
        const signal = AbortSignal.any([worker.signal, AbortSignal.timeout(10000)]);
        const start = process.hrtime.bigint();
        const result = await worker.send(path, args, signal);
        const ns = Number(process.hrtime.bigint() - start);
        const raw = path === "replay";
        if (raw) {
          assert.deepEqual(result, Buffer.from(expected));
        } else {
          assert.equal(result, 30);
        }
        if (i >= 0) {
          const key = raw ? "stage.nodeHttpReplay.ns" : "stage.connectClient.ns";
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
