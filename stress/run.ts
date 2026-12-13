import { createHook } from "node:async_hooks";
import { setImmediate as tick } from "node:timers/promises";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { bind, closeWorkers } from "../packages/go-content-mapper/dist/adapters/node/binding.js";
import { analyzeRevision } from "../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { createWorker } from "../packages/go-content-mapper/dist/runtime/worker-session.js";

function setting(name: string, fallback: number, maximum: number) {
  const value = Number(process.env[name] ?? fallback);
  assert(Number.isSafeInteger(value) && value >= 1 && value <= maximum, `${name} must be 1..${maximum}`);
  return value;
}

const rounds = setting("STRESS_ROUNDS", 100, 100_000);
const parallel = setting("STRESS_CONCURRENCY", 32, 128);
const cycles = setting("STRESS_CYCLES", 5, 100);

// Use a multi-megabyte payload to exercise dynamic loan growth.
const bytes = setting("STRESS_BYTES", 2 * 1024 * 1024, 16 * 1024 * 1024);
const scenarios = { concurrency, memory, lifecycle, recovery, cancellation, deadlines };
const selected = process.argv.slice(2);

if (selected.length > 1 || (selected.length && !Object.hasOwn(scenarios, selected[0]))) {
  throw new Error("Usage: node stress/run.ts [concurrency|memory|lifecycle|recovery|cancellation|deadlines]");
}

const path = fileURLToPath(new URL("./fixture/probe.go", import.meta.url));
const revision = analyzeRevision(path);
const { module, stamp } = revision;
const call = bind({ path, module, stamp });

async function pid() {
  const value = await call("PID", []);
  assert(typeof value === "number" && Number.isInteger(value) && value > 0);
  return value;
}

async function concurrency() {
  const first = await pid();

  for (let round = 0; round < rounds; round++) {
    const requests = Array.from({ length: parallel }, async (_, lane) => {
      const payload = new Uint8Array(4);
      new DataView(payload.buffer).setUint32(0, round * parallel + lane);
      assert.deepEqual(await call("Echo", [payload]), payload);
    });
    await Promise.all(requests);
  }

  assert.equal(await pid(), first);
  return { calls: rounds * parallel, parallel };
}

async function sample(completed: number) {
  const stats = await call("Collect", []);
  assert(stats && typeof stats === "object");
  assert("HeapBytes" in stats && typeof stats.HeapBytes === "bigint");
  assert("HeapObjects" in stats && typeof stats.HeapObjects === "bigint");
  assert("Goroutines" in stats && typeof stats.Goroutines === "number");
  const go = {
    heapBytes: Number(stats.HeapBytes),
    heapObjects: Number(stats.HeapObjects),
    goroutines: stats.Goroutines,
  };

  global.gc?.();
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  return { completed, node: { rss, heapUsed, arrayBuffers }, go };
}

async function memory() {
  const first = await pid();
  const payload = new Uint8Array(bytes);

  for (let i = 0; i < bytes; i++) {
    payload[i] = i % 251;
  }

  assert.deepEqual(await call("Echo", [payload]), payload);
  const samples = [await sample(0)];
  const interval = Math.ceil(rounds / 10);

  for (let i = 1; i <= rounds; i++) {
    payload[0] = i % 256;
    assert.deepEqual(await call("Echo", [payload]), payload);
    if (i % interval === 0 || i === rounds) {
      samples.push(await sample(i));
    }
  }

  assert.equal(await pid(), first);
  return { rounds, bytes, nodeForcedGC: !!global.gc, samples };
}

// Count resources created after the worker is warm. Destroy hooks run on a later tick.
async function deadlines() {
  const first = await pid();
  const pending = new Set<number>();
  const hook = createHook({
    init(id, type) {
      if (type === "Timeout") {
        pending.add(id);
      }
    },
    destroy(id) {
      pending.delete(id);
    },
  });
  hook.enable();
  try {
    for (let i = 0; i < rounds; i++) {
      assert.equal(await pid(), first);
    }
    await tick();
    await tick();
    assert.equal(pending.size, 0, "Completed calls retained deadline timers");
    return { calls: rounds, remainingTimeoutResources: pending.size };
  } finally {
    hook.disable();
  }
}

async function lifecycle() {
  for (let i = 0; i < cycles; i++) {
    const [first, second] = await Promise.all([pid(), pid()]);
    assert.equal(first, second);
    await Promise.all([closeWorkers(), closeWorkers()]);
    assert.throws(() => process.kill(first, 0), { code: "ESRCH" });
  }

  return { cycles };
}

async function waitForBlocked(worker: ReturnType<typeof createWorker>, count: number) {
  const deadline = performance.now() + 5_000;
  while ((await worker.call("Blocked", [])) !== count) {
    assert(performance.now() < deadline, "Timed out waiting for " + count + " blocked calls");
    await delay(10);
  }
}

// Abort calls in flight and at the tail of a saturated native backlog.
// Exercise the transport cancellation path without waiting for real deadlines.
async function cancellation() {
  const artifact = await buildWorker(revision);
  const worker = createWorker(() => artifact.binary, module);
  try {
    const session = await worker.start();
    for (let i = 0; i < cycles; i++) {
      const controllers = Array.from({ length: parallel }, () => new AbortController());
      const first = Promise.allSettled([session.send("Hold", {}, controllers[0].signal)]);
      await waitForBlocked(worker, 1);
      const queued = Promise.allSettled(
        controllers.slice(1).map(({ signal }) => session.send("Hold", {}, signal)),
      );
      await tick();
      for (const controller of controllers.reverse()) {
        controller.abort();
      }
      for (const result of [...(await first), ...(await queued)]) {
        assert.equal(result.status, "rejected");
        assert.equal(result.reason?.code, "GM_CANCELED");
      }
      await waitForBlocked(worker, 0);
      assert.equal(await worker.call("PID", []), session.pid);
    }
  } finally {
    await worker.stop();
    await artifact.remove();
  }
  return { cycles, parallel };
}

async function recovery() {
  const artifact = await buildWorker(revision);
  const worker = createWorker(() => artifact.binary, module);
  try {
    for (let i = 0; i < cycles; i++) {
      const session = await worker.start();
      assert(session.pid && session.pid > 0);
      assert.equal(await worker.call("PID", []), session.pid);

      // Confirm a running call before saturating the service. A control RPC
      // issued afterwards would queue behind the blocked requests.
      const running = Promise.allSettled([worker.call("Hold", [])]);
      await waitForBlocked(worker, 1);

      const queued = Promise.allSettled(Array.from({ length: parallel - 1 }, () => worker.call("Hold", [])));
      await tick();
      session.signal.throwIfAborted();
      process.kill(session.pid, "SIGKILL");
      for (const result of [...(await running), ...(await queued)]) {
        assert.equal(result.status, "rejected");
        assert.notEqual(result.reason?.name, "TimeoutError");
      }
      assert(session.signal.aborted);
      const [next, shared] = await Promise.all([worker.call("PID", []), worker.call("PID", [])]);
      assert.notEqual(next, session.pid);
      assert.equal(shared, next);
      assert.equal(await worker.call("Blocked", []), 0);
    }
  } finally {
    await worker.stop();
    await artifact.remove();
  }

  return { cycles, parallel };
}

for (const [scenario, run] of Object.entries(scenarios)) {
  if (selected.length && selected[0] !== scenario) {
    continue;
  }

  const start = performance.now();
  let result;
  try {
    result = await run();
  } finally {
    await closeWorkers();
  }

  console.log(JSON.stringify({ scenario, elapsedMs: performance.now() - start, ...result }));
}
