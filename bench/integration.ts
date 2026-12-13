import { sampleWakeup } from "./wakeup.ts";
import { stages } from "./stages.ts";
import assert from "node:assert/strict";
import { hrtime } from "node:process";
import { fileURLToPath } from "node:url";
import { bind, closeWorkers } from "../packages/go-content-mapper/dist/adapters/node/binding.js";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import {
  type createWorker,
  createWorkerGroup,
} from "../packages/go-content-mapper/dist/runtime/worker-session.js";

interface Options {
  rounds: number;
  warmup: number;
}

type Call = ReturnType<typeof createWorker>["call"];

export const source = fileURLToPath(new URL("./fixture/calls.go", import.meta.url));
const integers = Array.from({ length: 1024 }, (_, i) => i - 512);
const bytes = Uint8Array.from({ length: 64 * 1024 }, (_, i) => i & 255);
const rows = Array.from({ length: 32 }, (_, i) =>
  i % 8 === 0 ? null : { id: BigInt(i), label: "서울", scores: [-3, 0, 2, 10] },
);
const concurrent = Array.from({ length: 8 }, (_, i) => [i, 20]);

async function timed(call: Call, name: string, args: readonly unknown[]) {
  const start = hrtime.bigint();
  const result = await call(name, args);
  return { elapsed: Number(hrtime.bigint() - start), result };
}

export async function sampleCalls(call: Call, mode: string, { warmup, rounds }: Options) {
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

async function sampleStartup(open: () => ReturnType<typeof createWorker>, { warmup, rounds }: Options) {
  // Reuse one executable to isolate the shared spawn-to-ready path from Go compilation.
  const ready: number[] = [];
  for (let i = -warmup; i < rounds; i++) {
    const worker = open();
    try {
      const session = await worker.start();
      if (i >= 0) {
        ready.push(session.startupMs * 1e6);
      }
    } finally {
      await worker.stop();
    }
  }
  return ready;
}

export async function integration(
  options: Options,
  stageOptions: Options,
): Promise<Record<string, number[]>> {
  const revision = analyzeRevision(source);
  const dev = bind({ path: revision.file, stamp: revision.stamp, module: revision.module });
  const samples: Record<string, number[]> = {};

  try {
    const info = await dev.measureStartup();
    samples["dev.build.ns"] = [info.buildMs * 1e6];
    samples["dev.executable.bytes"] = [info.binaryBytes];
    Object.assign(samples, await sampleCalls(dev, "dev", options));
  } finally {
    await closeWorkers();
  }

  const artifact = await buildWorker(revision, { trimpath: true });
  const open = () => {
    const group = createWorkerGroup(() => artifact.binary);
    return { ...group, call: group.bind(revision.module) };
  };
  try {
    samples["prebuilt.build.ns"] = [artifact.buildMs * 1e6];
    samples["prebuilt.executable.bytes"] = [artifact.binaryBytes];
    samples["worker.ready.ns"] = await sampleStartup(open, options);

    Object.assign(samples, await stages(artifact.binary, revision.module, stageOptions));
    const worker = open();
    try {
      await worker.start();
      // Readiness precedes the first native connection. Keep that cost visible.
      const first = await timed(worker.call, "Add", [10, 20]);
      assert.equal(first.result, 30);
      samples["prebuilt.firstCall.ns"] = [first.elapsed];
      Object.assign(samples, await sampleCalls(worker.call, "prebuilt", options));
      Object.assign(samples, await sampleWakeup(worker, options.rounds));
    } finally {
      await worker.stop();
    }
  } finally {
    await artifact.remove();
  }

  return samples;
}
