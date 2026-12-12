import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { analyze } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { cache, root } from "../packages/go-content-mapper/dist/compiler/workspace.js";
import { bind, closeWorkers } from "../packages/go-content-mapper/dist/adapters/node/binding.js";
import { packageStamp } from "../packages/go-content-mapper/dist/compiler/sources.js";
import type { Transport } from "../packages/go-content-mapper/dist/contract.js";

const path = join(root, "tests", "fixtures", "arithmetic", "math.go");
const stamp = packageStamp(path);
const values = Array.from({ length: 1_024 }, (_, i) => i - 512);
const rounds = 300;
const parallel = 8;
const batches = 40;
const stdCache = process.env.GOCACHE;
const scratch = new Map<Transport, string>();
const coldBuild = new Map<Transport, number>();
const modes: Transport[] = ["json", "connect"];
const results: {
  row: Record<string, string | number | undefined>;
  call: ReturnType<typeof bind>;
  add: number[];
  array: number[];
  concurrent: number[];
}[] = [];

const ms = (value: number) => Number(value.toFixed(3));
function percentiles(samples: number[]) {
  samples.sort((a, b) => a - b);
  return {
    p50: ms(samples[Math.ceil(samples.length * 0.5) - 1]),
    p95: ms(samples[Math.ceil(samples.length * 0.95) - 1]),
  };
}

async function open(mode: Transport) {
  const module = analyze(path, { runtime: true, transport: mode });
  const call = bind({ path, stamp, module, transport: mode });
  const timings = await call.measureStartup();
  return {
    call,
    timings,
    descriptorBytes: Buffer.from(module.schema ?? "", "base64").length,
    descriptorMs: ms((module.schemaNs ?? 0) / 1e6),
  };
}

async function timed(
  samples: number[],
  call: ReturnType<typeof bind>,
  name: string,
  args: unknown[],
  expected: unknown,
) {
  const start = performance.now();
  const value = await call(name, args);
  samples.push(performance.now() - start);
  assert.deepEqual(value, expected);
}

try {
  if (process.argv.includes("--cold")) {
    for (const mode of modes) {
      const privateCache = await mkdtemp(join(cache, "benchmark-"));
      scratch.set(mode, privateCache);
      process.env.GOCACHE = privateCache;
      const cold = await open(mode);
      coldBuild.set(mode, ms(cold.timings.buildMs));
      await closeWorkers();
    }
  }
  for (const mode of modes) {
    if (scratch.has(mode)) process.env.GOCACHE = scratch.get(mode);
    const { call, timings, descriptorMs, descriptorBytes } = await open(mode);
    const row = {
      mode,
      coldBuildMs: coldBuild.get(mode),
      cachedBuildMs: ms(timings.buildMs),
      spawnToReadyMs: ms(timings.startupMs),
      binaryBytes: timings.binaryBytes,
      descriptorBytes,
      descriptorMs,
    };
    results.push({ row, call, add: [], array: [], concurrent: [] });
  }

  for (const { call } of results) {
    for (let i = 0; i < 30; i += 1) {
      assert.equal(await call("Add", [10, 20]), 30);
      assert.deepEqual(await call("EchoSlice", [values]), values);
    }
  }
  for (let i = 0; i < rounds; i += 1) {
    // Alternate which transport runs first to reduce ordering bias.
    for (const index of [i % 2, 1 - (i % 2)]) {
      const { add, array, call } = results[index];
      await timed(add, call, "Add", [10, 20], 30);
      await timed(array, call, "EchoSlice", [values], values);
    }
  }
  for (let i = 0; i < batches; i += 1) {
    for (const index of [i % 2, 1 - (i % 2)]) {
      const { concurrent, call } = results[index];
      await Promise.all(Array.from({ length: parallel }, () => timed(concurrent, call, "Add", [10, 20], 30)));
    }
  }
  console.log(
    JSON.stringify(
      {
        rounds,
        arrayElements: values.length,
        parallel,
        batches,
        methods: results.map(({ row, add, array, concurrent }) => ({
          ...row,
          addMs: percentiles(add),
          arrayMs: percentiles(array),
          parallelAddMs: percentiles(concurrent),
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await closeWorkers();
  if (stdCache === undefined) delete process.env.GOCACHE;
  else process.env.GOCACHE = stdCache;
  for (const directory of scratch.values()) {
    const target = await realpath(directory);
    assert.equal(dirname(target), resolve(await realpath(cache)));
    await rm(target, { recursive: true, force: true });
  }
}
