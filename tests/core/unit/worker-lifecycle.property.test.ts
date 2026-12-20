import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import * as binding from "../../../packages/go-content-mapper/src/platform/binding.js";
import { invokeWorker, type WorkerSession } from "../../../packages/go-content-mapper/src/runtime/client.js";
import * as processManager from "../../../packages/go-content-mapper/src/runtime/worker-process.js";
import { createWorkerGroup } from "../../../packages/go-content-mapper/src/runtime/worker-session.js";
import { sampling } from "../../support/property.ts";

function nativeClient() {
  return {
    close: vi.fn<() => void>(),
    connect: vi.fn<() => Promise<void>>(),
    keepAlive: vi.fn<() => void>(),
    onOperation: vi.fn<() => void>(),
    publish: vi.fn<() => boolean>(),
    receive: vi.fn<() => undefined>(),
    send: vi.fn<binding.NativeClient["send"]>(),
    cancel: vi.fn<binding.NativeClient["cancel"]>(),
  };
}

describe("worker startup", () => {
  test("closing while opening the native client releases it without a handshake", async () => {
    const worker = createWorkerGroup(() => "worker", "native");
    const client = nativeClient();
    using open = vi.spyOn(binding, "openClient").mockImplementation(() => {
      void worker.stop();
      return client;
    });
    await expect(worker.start()).rejects.toThrow("closed");
    await worker.stop();
    expect(open).toHaveBeenCalledOnce();
    expect(client.connect).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  test("synchronous spawn failures release the client and preserve the shared failure", async () => {
    using open = vi.spyOn(binding, "openClient");
    const worker = createWorkerGroup(() => "invalid\0binary", "native");
    for (let attempt = 1; attempt <= 2; attempt++) {
      const client = nativeClient();
      open.mockReturnValueOnce(client);
      const opening = worker.start();
      expect(worker.start()).toBe(opening);
      await expect(opening).rejects.toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
      expect(open).toHaveBeenCalledTimes(attempt);
      // The Go bootstrap reads a fixed-width service name for each launch.
      expect(open.mock.calls[attempt - 1][1]).toMatch(/^gomapper-[a-f0-9]{48}$/);
      expect(client.close).toHaveBeenCalledOnce();
    }
    expect(open.mock.calls[0][1]).not.toBe(open.mock.calls[1][1]);
    await worker.stop();
  });

  test("closing while resolving a binary prevents a late spawn", async () => {
    const binary = Promise.withResolvers<string>();
    const start = vi.spyOn(processManager, "startWorker");
    try {
      const worker = createWorkerGroup(() => binary.promise);
      const pending = worker.start();
      await Promise.resolve();
      const stopped = worker.stop();
      expect(worker.stop()).toBe(stopped);
      await expect(pending).rejects.toThrow("closed");
      await stopped;
      binary.resolve("late");
      await Promise.resolve();
      expect(start).not.toHaveBeenCalled();
    } finally {
      start.mockRestore();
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
        const worker = createWorkerGroup(() => "worker", "native");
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
        const worker: WorkerSession = {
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
          if (first === delay) {
            expected.push(String(i));
          } else if (first === deadline) {
            expected.push("TimeoutError");
          } else {
            expected.push("worker exited");
          }
          requests.push(
            invokeWorker(worker, String(i), { delay }).catch((error: Error) =>
              error.name === "TimeoutError" ? error.name : error.message,
            ),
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
