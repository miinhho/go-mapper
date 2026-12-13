import { resolve } from "node:path";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { createWorker } from "../packages/go-content-mapper/dist/runtime/worker-session.js";
import { sampleCalls, source } from "./integration.ts";
import { makeReport, save } from "./runner.ts";
import { summarize } from "./report.ts";

// Run identical prebuilt calls on two instances of the same executable.
// Alternate complete batches so the second path does not always get a warmer host.
const report = makeReport("messaging");
const options = { rounds: 120, warmup: 40 };
const repeats = 6;
report.options = { suite: "messaging", ...options, repeats };
const revision = analyzeRevision(source);
const addon = resolve(".go-mapper/native/shm.node");
process.env.GO_MAPPER_SHM_ADDON = addon;
const artifact = await buildWorker(revision, { trimpath: true });
const open = () => artifact.binary;
const workers = [
  { name: "connect", session: createWorker(open, revision.module, "") },
  { name: "shared", session: createWorker(open, revision.module, addon) },
];

try {
  for (const { session } of workers) {
    await session.start();
  }
  for (let i = 0; i < repeats; i++) {
    for (const { name, session } of workers) {
      const batch = await sampleCalls(session.call, name, options);
      for (const [key, values] of Object.entries(batch)) {
        (report.samples[key] ??= []).push(...values);
      }
    }
    workers.reverse();
  }
  console.table(summarize(report));
  save(report);
} finally {
  await Promise.allSettled(workers.map(({ session }) => session.stop()));
  await artifact.remove();
}
