import { afterEach, describe, expect, test, vi } from "vitest";
import { invokeWorker, type WorkerSession } from "../../../packages/go-content-mapper/src/runtime/client.js";

afterEach(() => {
  vi.useRealTimers();
});

function fixture() {
  const session = new AbortController();
  const stop = vi.fn<WorkerSession["stop"]>(async () => {});
  const send: WorkerSession["send"] = async (name, _, signal) => {
    if (name.startsWith("GM_")) {
      throw Object.assign(new Error(name), { code: name });
    }
    if (name === "Fail") {
      throw new Error("Go error");
    }
    if (name === "Wait") {
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("transport canceled")), { once: true });
      });
    }
    return 30;
  };
  const worker: WorkerSession = { signal: session.signal, send, stop, startupMs: 0, callTimeoutMs: 10_000 };
  return { call: (name: string) => invokeWorker(worker, name, {}), session, stop };
}

describe("call deadlines", () => {
  test("settled worker calls release their deadline timers immediately", async () => {
    vi.useFakeTimers();
    const { call } = fixture();
    const requests = Array.from({ length: 100 }, () => call("Add"));
    expect(vi.getTimerCount()).toBe(requests.length);
    await Promise.all(requests);
    expect(vi.getTimerCount()).toBe(0);

    await expect(call("Fail")).rejects.toThrow("Go error");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a deadline aborts only its pending call and worker shutdown releases other timers", async () => {
    vi.useFakeTimers();
    const { call, stop, session } = fixture();
    const first = call("Wait");
    vi.advanceTimersByTime(3000);
    const reason = new Error("worker stopped");
    const later = call("Wait");
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(7000);
    await expect(first).rejects.toMatchObject({ name: "TimeoutError" });
    expect(vi.getTimerCount()).toBe(1);
    await expect(call("Add")).resolves.toBe(30);
    expect(stop).not.toHaveBeenCalled();

    session.abort(reason);
    await expect(later).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test.each([
  ["GM_CLOSED", 1],
  ["GM_DISCONNECTED", 1],
  ["GM_CANCELED", 0],
  ["GM_ERROR", 0],
  ["GM_BUSY", 0],
] as const)("retires the session only for terminal client failures (%s)", async (code, count) => {
  const { call, stop } = fixture();
  await expect(call(code)).rejects.toMatchObject({ code });
  expect(stop).toHaveBeenCalledTimes(count);
});
