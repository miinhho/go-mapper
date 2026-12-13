import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { executable } from "../packages/go-content-mapper/dist/compiler/workspace.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { createWorker } from "../packages/go-content-mapper/dist/runtime/worker-session.js";

import { sampleCalls } from "./integration/calls.ts";
import { summarize, type Report } from "./core/report.ts";
import {
  callsFixture,
  command,
  makeReport,
  goCount,
  goDurationMs,
  options,
  save,
  workspace,
} from "./core/runner.ts";
import { parseGo } from "./core/go-output.ts";

const root = resolve(workspace, ".go-mapper", "bench");
const host = makeReport("pair");
assert.match(host.revision, /^[a-f0-9]{40}$/, "Snapshot and compare from a clean checkout");
const revision = analyzeRevision(callsFixture);
const workload = {
  bench: command("git", "rev-parse", "HEAD:bench"),
  client: command("git", "rev-parse", "HEAD:packages/go-content-mapper/src"),
  native: command("git", "rev-parse", "HEAD:native"),
  modules: command("git", "rev-parse", "HEAD:MODULE.bazel"),
  lock: command("git", "rev-parse", "HEAD:pnpm-lock.yaml"),
  schema: revision.module.schema,
  environment: host.environment,
};

function paths(id: string) {
  assert.match(id, /^[a-f0-9]{40}$/, "Use the full commit ID printed by the benchmark snapshot command");
  const dir = resolve(root, id);
  return {
    dir,
    test: resolve(dir, "bench" + executable),
    worker: resolve(dir, "worker" + executable),
    manifest: resolve(dir, "manifest.json"),
  };
}

async function snapshot() {
  const files = paths(host.revision);
  mkdirSync(files.dir, { recursive: true });
  command("go", "test", "-c", "-o", files.test, "./bench/go");
  const artifact = await buildWorker(revision, { trimpath: true });
  try {
    copyFileSync(artifact.binary, files.worker);
    writeFileSync(files.manifest, JSON.stringify(workload));
  } finally {
    await artifact.remove();
  }
  console.log(host.revision);
}

function load(id: string) {
  const files = paths(id);
  assert.deepEqual(
    JSON.parse(readFileSync(files.manifest, "utf8")),
    workload,
    "Different benchmark, TS client, native runtime, build modules, schema or host",
  );
  const report: Report = { ...host, revision: id, samples: {} };
  return { files, report, raw: [] as string[] };
}

async function measure({ files, report, raw }: ReturnType<typeof load>) {
  const output = command(
    files.test,
    "-test.run=^$",
    "-test.bench=^Benchmark(Binding|CodecEncode|ProtobufBinding|Marshal|Unmarshal|Direct)$",
    "-test.benchmem",
    "-test.benchtime=" + goDurationMs + "ms",
  );
  raw.push(output);
  const samples = parseGo(output, 1);
  const worker = createWorker(() => files.worker, revision.module);
  try {
    await worker.start();
    Object.assign(samples, await sampleCalls(worker.call, "prebuilt", options));
  } finally {
    await worker.stop();
  }
  if (Object.keys(report.samples).length) {
    assert.deepEqual(Object.keys(samples).sort(), Object.keys(report.samples).sort());
  }
  for (const [name, values] of Object.entries(samples)) {
    (report.samples[name] ??= []).push(...values);
  }
}

async function compare(base: string, current: string) {
  assert.notEqual(base, current);
  const a = load(base);
  const b = load(current);
  for (let i = 0; i < goCount; i++) {
    for (const entry of i % 2 ? [b, a] : [a, b]) {
      console.log(i + 1, entry.report.revision);
      await measure(entry);
    }
  }
  console.table(summarize(b.report, a.report));
  for (const entry of [a, b]) {
    save(entry.report);
    writeFileSync(
      resolve(root, "pair-" + entry.report.date.replaceAll(":", "-") + "-" + entry.report.revision + ".txt"),
      entry.raw.join("\n") + "\n",
    );
  }
}

const [mode, base, current] = process.argv.slice(2);
if (mode === "snapshot") {
  await snapshot();
} else if (mode === "compare") {
  await compare(base, current);
} else {
  throw new Error("Expected snapshot or compare");
}
