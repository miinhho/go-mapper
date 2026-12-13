import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { expect, test, vi } from "vitest";
import * as processManager from "../../packages/go-content-mapper/src/runtime/worker-process.js";
import { createWorkerGroup } from "../../packages/go-content-mapper/src/runtime/worker-session.js";
import { sampling } from "../support/property.ts";

test("synchronous process creation failures clean up readiness files before retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "mapper-failed-start-"));
  const worker = createWorkerGroup(() => "invalid\0binary", root);
  try {
    for (const key of ["TEMP", "TMP", "TMPDIR"]) {
      vi.stubEnv(key, root);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const opening = worker.start();
      expect(worker.start()).toBe(opening);
      await expect(opening).rejects.toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
    }
    expect(await readdir(root)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await worker.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent starts share a generation until it exits or the group is closed", async () => {
  const operations = fc.array(fc.record({ width: fc.integer({ min: 1, max: 8 }), exit: fc.boolean() }));
  await fc.assert(
    fc.asyncProperty(operations, async (steps) => {
      const exits: (() => void)[] = [];
      const closed: number[] = [];
      using start = vi.spyOn(processManager, "startWorker").mockImplementation(async (_, __, onExit) => {
        const pid = exits.push(onExit);
        return {
          pid,
          send: async () => undefined,
          startupMs: 0,
          callTimeoutMs: 10,
          signal: new AbortController().signal,
          stop: async () => {
            closed.push(pid);
            onExit();
          },
        };
      });
      const worker = createWorkerGroup(() => "worker");
      let generation = 0;
      let live = false;
      for (const step of steps) {
        if (!live) {
          generation++;
          live = true;
        }
        const sessions = await Promise.all(Array.from({ length: step.width }, worker.start));
        expect(sessions.map((session) => session.pid)).toEqual(Array(step.width).fill(generation));
        if (step.exit) {
          exits[generation - 1]();
          live = false;
        }
      }
      await Promise.all([worker.stop(), worker.stop()]);
      await expect(worker.start()).rejects.toThrow("closed");
      expect(start).toHaveBeenCalledTimes(generation);
      expect(closed).toEqual(live ? [generation] : []);
    }),
    sampling,
  );
});

test("overlapping calls settle on their own reply, deadline or worker exit", async () => {
  const calls = fc.array(
    fc.record({ gap: fc.integer({ min: 0, max: 2 }), latency: fc.integer({ min: 0, max: 5 }) }),
    { minLength: 1, maxLength: 8 },
  );
  vi.useFakeTimers();
  try {
    await fc.assert(
      fc.asyncProperty(calls, fc.integer({ min: 0, max: 4 }), async (schedule, grace) => {
        // Separate start/exit, reply and deadline ticks so the model never breaks ties.
        const deadline = 8;
        const shutdown = (schedule.reduce((total, call) => total + call.gap, 0) + grace) * 3;
        const controller = new AbortController();
        const worker: processManager.WorkerSession = {
          startupMs: 0,
          callTimeoutMs: deadline,
          signal: controller.signal,
          stop: async () => controller.abort(new Error("worker exited")),
          send: (id, { delay }, signal) =>
            new Promise((resolve, reject) => {
              const reply = setTimeout(() => resolve(id), Number(delay));
              signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(reply);
                  reject(new Error("transport canceled"));
                },
                { once: true },
              );
            }),
        };
        const requests: Promise<unknown>[] = [];
        const expected: string[] = [];
        let now = 0;
        for (const [i, { gap, latency }] of schedule.entries()) {
          await vi.advanceTimersByTimeAsync(gap * 3);
          now += gap * 3;
          const delay = latency * 3 + 1;
          const first = Math.min(delay, deadline, shutdown - now);
          expected.push(first === delay ? String(i) : first === deadline ? "TimeoutError" : "worker exited");
          requests.push(
            processManager
              .invokeWorker(worker, String(i), { delay })
              .catch((error: Error) => (error.name === "TimeoutError" ? error.name : error.message)),
          );
        }
        await vi.advanceTimersByTimeAsync(shutdown - now);
        await worker.stop();
        expect(await Promise.all(requests)).toEqual(expected);
        expect(vi.getTimerCount()).toBe(0);
      }),
      sampling,
    );
  } finally {
    vi.useRealTimers();
  }
});
