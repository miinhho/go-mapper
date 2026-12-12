import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { analyze } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { cache, root } from "../packages/go-content-mapper/dist/compiler/workspace.js";
import { bind, closeWorkers } from "../packages/go-content-mapper/dist/adapters/node/binding.js";
import { packageStamp } from "../packages/go-content-mapper/dist/compiler/sources.js";

const path = join(root, "tests", "fixtures", "arithmetic", "math.go");
const module = analyze(path, { runtime: true });
const stamp = packageStamp(path);
const values = Array.from({ length: 1_024 }, (_, i) => i - 512);
const rounds = 300;
const parallel = 8;
const batches = 40;
const previousCache = process.env.GOCACHE;
let scratch: string | undefined;

function percentiles(samples: number[]) {
  samples.sort((a, b) => a - b);
  return {
    p50: samples[Math.ceil(samples.length * 0.5) - 1],
    p95: samples[Math.ceil(samples.length * 0.95) - 1],
  };
}

try {
  let coldBuildMs;
  if (process.argv.includes("--cold")) {
    scratch = await mkdtemp(join(cache, "benchmark-"));
    process.env.GOCACHE = scratch;
    const cold = bind({ path, stamp, module });
    coldBuildMs = (await cold.measureStartup()).buildMs;
    await closeWorkers();
  }
  const call = bind({ path, stamp, module });
  const timings = await call.measureStartup();
  const add: number[] = [];
  const array: number[] = [];
  const concurrent: number[] = [];
  async function timed(samples: number[], name: string, args: unknown[], expected: unknown) {
    const start = performance.now();
    const value = await call(name, args);
    samples.push(performance.now() - start);
    assert.deepEqual(value, expected);
  }

  for (let i = 0; i < 30; i += 1) {
    assert.equal(await call("Add", [10, 20]), 30);
    assert.deepEqual(await call("EchoSlice", [values]), values);
  }
  for (let i = 0; i < rounds; i += 1) {
    await timed(add, "Add", [10, 20], 30);
    await timed(array, "EchoSlice", [values], values);
  }
  for (let i = 0; i < batches; i += 1) {
    await Promise.all(Array.from({ length: parallel }, () => timed(concurrent, "Add", [10, 20], 30)));
  }
  console.log(
    JSON.stringify(
      {
        rounds,
        arrayElements: values.length,
        parallel,
        batches,
        coldBuildMs,
        ...timings,
        descriptorBytes: Buffer.from(module.schema, "base64").length,
        descriptorMs: (module.schemaNs ?? 0) / 1e6,
        addMs: percentiles(add),
        arrayMs: percentiles(array),
        parallelAddMs: percentiles(concurrent),
      },
      null,
      2,
    ),
  );
} finally {
  await closeWorkers();
  if (previousCache === undefined) delete process.env.GOCACHE;
  else process.env.GOCACHE = previousCache;
  if (scratch) {
    const target = await realpath(scratch);
    assert.equal(dirname(target), await realpath(cache));
    await rm(target, { recursive: true, force: true });
  }
}
