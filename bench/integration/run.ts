import assert from "node:assert/strict";

import { bind, closeWorkers } from "../../packages/go-content-mapper/dist/adapters/node/binding.js";
import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../packages/go-content-mapper/dist/compiler/worker-build.js";
import {
  type createWorker,
  createWorkerGroup,
} from "../../packages/go-content-mapper/dist/runtime/worker-session.js";

import { sampleWakeup } from "./wakeup.ts";
import { stages } from "./stages.ts";
import { callsFixture, type Sampling } from "../core/runner.ts";
import { sampleCalls, timed } from "./calls.ts";

async function sampleStartup(open: () => ReturnType<typeof createWorker>, { warmup, rounds }: Sampling) {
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
  options: Sampling,
  stageOptions: Sampling,
): Promise<Record<string, number[]>> {
  const revision = analyzeRevision(callsFixture);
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
