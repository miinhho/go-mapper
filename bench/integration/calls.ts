import assert from "node:assert/strict";
import { hrtime } from "node:process";

import type { WorkerModule } from "../../packages/go-content-mapper/dist/contract.js";
import { createWorkerGroup } from "../../packages/go-content-mapper/dist/runtime/worker-session.js";

import type { Sampling } from "../core/runner.ts";

export function openPrebuilt(binary: string, module: WorkerModule) {
  const group = createWorkerGroup(() => binary);
  return { ...group, call: group.bind(module) };
}

type Call = ReturnType<typeof openPrebuilt>["call"];

const integers = Array.from({ length: 1024 }, (_, i) => i - 512);
const bytes = Uint8Array.from({ length: 64 * 1024 }, (_, i) => i & 255);
const rows = Array.from({ length: 32 }, (_, i) =>
  i % 8 === 0 ? null : { id: BigInt(i), label: "서울", scores: [-3, 0, 2, 10] },
);
const concurrent = Array.from({ length: 8 }, (_, i) => [i, 20]);

export async function timed(call: Call, name: string, args: readonly unknown[]) {
  const start = hrtime.bigint();
  const result = await call(name, args);
  return { elapsed: Number(hrtime.bigint() - start), result };
}

export async function sampleCalls(call: Call, mode: string, { warmup, rounds }: Sampling) {
  const add: number[] = [];
  const array: number[] = [];
  const buffer: number[] = [];
  const nested: number[] = [];
  const throughput: number[] = [];
  const parallel: number[] = [];

  for (let i = -warmup; i < rounds; i++) {
    const scalar = await timed(call, "Add", [10, 20]);
    const list = await timed(call, "EchoInts", [integers]);
    const data = await timed(call, "EchoBytes", [bytes]);
    const objects = await timed(call, "EchoRows", [rows]);
    const started = hrtime.bigint();
    const batch = await Promise.all(concurrent.map((args) => timed(call, "Add", args)));

    const elapsed = Number(hrtime.bigint() - started);

    // Validate after the last concurrent response so assertions never delay a sibling call.
    assert.deepEqual(objects.result, rows);
    assert.equal(scalar.result, 30);
    assert.deepEqual(list.result, integers);
    assert.deepEqual(data.result, bytes);
    for (const [index, response] of batch.entries()) {
      assert.equal(response.result, index + 20);
    }

    if (i >= 0) {
      add.push(scalar.elapsed);
      array.push(list.elapsed);
      buffer.push(data.elapsed);
      nested.push(objects.elapsed);
      throughput.push((batch.length * 1e9) / elapsed);
      parallel.push(...batch.map((response) => response.elapsed));
    }
  }

  return {
    [`${mode}.nested.ns`]: nested,
    [`${mode}.batch8.callsPerSecond`]: throughput,
    [`${mode}.add.ns`]: add,
    [`${mode}.int32x1024.ns`]: array,
    [`${mode}.bytes64KiB.ns`]: buffer,
    [`${mode}.addConcurrent8.ns`]: parallel,
  };
}
