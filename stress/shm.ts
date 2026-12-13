import assert from "node:assert/strict";
import { statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { createWorker } from "../packages/go-content-mapper/dist/runtime/worker-session.js";

const mib = 1024 * 1024;
const { blocks, bsize } = statfsSync("/dev/shm");
const limit = blocks * bsize;
const constrained = limit === 64 * mib;
assert(constrained || limit === 256 * mib, "Use a dedicated 64 or 256 MiB /dev/shm");
const used = () => limit - statfsSync("/dev/shm").bfree * bsize;
const baseline = used();
assert.equal(baseline, 0, "Run in an empty, isolated mount");

const revision = analyzeRevision(fileURLToPath(new URL("./fixture/probe.go", import.meta.url)));
const artifact = await buildWorker(revision);
const create = () => createWorker(() => artifact.binary, revision.module);
type Worker = ReturnType<typeof create>;

async function single() {
  const worker = create();
  try {
    const { pid } = await worker.start();
    if (constrained) {
      // The native client opens lazily. Simulate another process consuming
      // space between worker readiness and the first request.
      const file = "/dev/shm/gomapper-pressure-" + process.pid;
      writeFileSync(file, new Uint8Array(limit - used() - bsize), { flag: "wx" });
      try {
        await assert.rejects(worker.call("PID", []), { code: "GM_SHM_FULL" });
      } finally {
        unlinkSync(file);
      }
    }
    assert.equal(await worker.call("PID", []), pid);
    const large = new Uint8Array(65 * mib);
    for (const invoke of [() => worker.call("Echo", [large]), () => worker.call("LargeReply", [])]) {
      if (constrained) {
        await assert.rejects(invoke(), { code: "GM_SHM_FULL" });
      } else {
        assert.deepEqual(await invoke(), large);
      }
      assert.equal(await worker.call("PID", []), pid);
    }
    // After the first echo, a 64 MiB mount has less than 24 MiB free.
    // The next call can reuse the same request and response slots.
    const reusable = new Uint8Array(24 * mib);
    for (const value of [1, 2]) {
      reusable.fill(value);
      assert.deepEqual(await worker.call("Echo", [reusable]), reusable);
    }
  } finally {
    await worker.stop();
  }
}

async function cancel(worker: Worker) {
  const session = await worker.start();
  const controller = new AbortController();
  const canceled = assert.rejects(session.send("Hold", {}, controller.signal), { code: "GM_CANCELED" });
  const deadline = performance.now() + 5000;
  while ((await worker.call("Blocked", [])) !== 1) {
    assert(performance.now() < deadline);
    await delay(10);
  }
  controller.abort();
  await canceled;
  while ((await worker.call("Blocked", [])) !== 0) {
    assert(performance.now() < deadline);
    await delay(10);
  }
}

async function concurrent(parallel: number) {
  const workers = Array.from({ length: 4 }, create);
  const pids = () => Promise.all(workers.map((worker) => worker.call("PID", [])));
  let peak = 0;
  const sample = () => {
    peak = Math.max(used(), peak);
  };
  const timer = setInterval(sample, 2);
  try {
    const before = await pids();
    assert.equal(new Set(before).size, workers.length);
    const idle = used();
    const bytes = (8 * mib) / parallel;
    const calls = workers.flatMap((worker, index) =>
      Array.from({ length: parallel }, async (_, lane) => {
        const data = new Uint8Array(bytes).fill(index * parallel + lane + 1);
        assert.deepEqual(await worker.call("Echo", [data]), data);
      }),
    );
    const results = await Promise.allSettled(calls);
    sample();
    const failures = results.filter((result) => result.status === "rejected");
    for (const failure of failures) {
      assert.equal(failure.reason?.code, "GM_SHM_FULL", String(failure.reason));
    }
    assert.equal(failures.length > 0, constrained);
    assert(failures.length < calls.length);
    assert.deepEqual(await pids(), before);
    const small = new Uint8Array(1024).fill(42);
    for (const worker of workers) {
      assert.deepEqual(await worker.call("Echo", [small]), small);
    }
    const retained = used();
    await cancel(workers[0]);
    const afterCancel = used();
    const session = await workers[0].start();
    assert(session.pid);
    const stopped = once(session.signal, "abort", { signal: AbortSignal.timeout(5000) });
    process.kill(session.pid, "SIGKILL");
    await stopped;
    const afterKill = used();
    assert(afterKill < afterCancel, "Killed worker retained its shared memory");
    const restarted = await pids();
    assert.notEqual(restarted[0], before[0]);
    assert.deepEqual(restarted.slice(1), before.slice(1));
    return {
      limit,
      parallel,
      bytes,
      rejected: failures.length,
      idle,
      peak,
      retained,
      afterCancel,
      afterKill,
      afterRestart: used(),
    };
  } finally {
    clearInterval(timer);
    await Promise.all(workers.map((worker) => worker.stop()));
  }
}

try {
  await single();
  // iceoryx2 keeps a global node management file across sessions.
  const management = used();
  assert(management <= bsize);
  for (const parallel of [1, 4]) {
    const report = await concurrent(parallel);
    const afterStop = used();
    console.log(JSON.stringify({ ...report, afterStop }));
    assert.equal(afterStop, management);
  }
} finally {
  await artifact.remove();
}
