import { getEventListeners } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { NativeClient } from "../../packages/go-content-mapper/src/platform/binding.js";
import { Failure, routerFor, type Target } from "../../packages/go-content-mapper/src/runtime/router.js";

afterEach(() => {
  vi.useRealTimers();
});

function channel() {
  vi.useFakeTimers();
  const worker = new AbortController();
  const stop = vi.fn<() => Promise<void>>(async () => {});
  let ready: () => void;
  const queue: Buffer[] = [];
  const native = {
    keepAlive: vi.fn<NativeClient["keepAlive"]>(),
    onOperation(fn: () => void) {
      ready = fn;
    },
    receive: () => queue.shift(),
    publish: vi.fn<NativeClient["publish"]>(() => true),
    cancel: vi.fn<NativeClient["cancel"]>(),
    close: vi.fn<NativeClient["close"]>(),
    send: vi.fn<NativeClient["send"]>(),
  };
  const router = routerFor(native, worker.signal, stop);
  const target = {
    signal: worker.signal,
    timeout: false,
    run: vi.fn<Target["run"]>().mockResolvedValue(Buffer.from([42])),
    abort: vi.fn<Target["abort"]>(),
  } satisfies Target;

  async function receive(frame: Buffer) {
    queue.push(frame);
    ready();
    await vi.advanceTimersByTimeAsync(0);
  }

  function deliver(id: number, operation = 1n) {
    const frame = Buffer.alloc(25);
    frame.writeBigUInt64LE(operation);
    frame[7] = 5;
    frame.writeBigUInt64LE(BigInt(id), 8);
    frame.writeBigUInt64LE(17n, 16);
    frame[24] = 9;
    return receive(frame);
  }
  return { router, native, worker, stop, target, deliver, receive };
}

test("listener replies retain the full operation ID and distinguish errors from end of input", async () => {
  const { router, native, target, deliver } = channel();
  const id = router.register(target, true);
  const other = router.register(target, true);
  expect(id).toBeGreaterThanOrEqual(2 ** 52);
  expect(other).not.toBe(id);
  const temporary = router.register(target, false);
  router.remove(temporary);
  expect(native.keepAlive.mock.calls).toEqual([[true]]);
  target.run
    .mockRejectedValueOnce(Failure.rejected(new Error("retry"), true))
    .mockRejectedValueOnce(Failure.end());
  await deliver(id, 2n ** 53n - 1n);
  await deliver(other, 2n);
  expect(target.run).toHaveBeenCalledWith(5, 17, Buffer.from([9]));
  expect(native.publish.mock.calls).toEqual([
    [Buffer.from([255, 255, 255, 255, 255, 255, 31, 1, ...Buffer.from("retry")])],
    [Buffer.from([2, 0, 0, 0, 0, 0, 0, 2])],
  ]);
  expect(target.abort).not.toHaveBeenCalled();
  router.remove(id);
  router.remove(id);
  expect(native.keepAlive).toHaveBeenCalledTimes(1);
  router.remove(other);
  expect(native.keepAlive.mock.calls).toEqual([[true], [false]]);
});

test.each([true, false])(
  "release during backpressure settles only detached Go waiters (listener %s)",
  async (keep) => {
    const { router, native, target, deliver } = channel();
    const id = router.register(target, keep);
    expect(native.keepAlive.mock.calls).toEqual(keep ? [[true]] : []);
    native.publish.mockReturnValueOnce(false);
    await deliver(id);
    expect(native.publish.mock.calls).toEqual([[Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 42])]]);
    router.remove(id);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.publish.mock.calls.slice(1)).toEqual(keep ? [[Buffer.from([1, 0, 0, 0, 0, 0, 0, 3])]] : []);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("an oversized result fails one listener and a failed terminal reply stops the worker", async () => {
  const { router, native, target, deliver, stop } = channel();
  const id = router.register(target, true);
  const other = vi.fn<Target["abort"]>();
  router.register({ ...target, abort: other }, true);
  const full = new Error("shared memory full");
  native.publish.mockImplementationOnce(() => {
    throw full;
  });
  await deliver(id);
  expect(target.abort).toHaveBeenCalledWith(full);
  expect(native.publish).toHaveBeenLastCalledWith(Buffer.from([1, 0, 0, 0, 0, 0, 0, 3]));
  expect(other).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
  router.remove(id);
  const disconnected = new Error("disconnected");
  native.publish
    .mockImplementationOnce(() => {
      throw disconnected;
    })
    .mockImplementationOnce(() => {
      throw disconnected;
    });
  await deliver(id, 2n);
  expect(target.run).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(other).toHaveBeenCalledWith(disconnected);
  expect(() => router.register(target, true)).toThrow("channel has failed");
});

test("a listener deadline removes the abort handler and ignores a late result", async () => {
  const { router, native, target, deliver } = channel();
  const owner = new AbortController();
  const pending = Promise.withResolvers<Uint8Array>();
  target.run.mockReturnValue(pending.promise);
  const id = router.register({ ...target, signal: owner.signal, timeout: 25 }, true);
  await deliver(id);
  await vi.advanceTimersByTimeAsync(24);
  expect(native.publish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(target.abort).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
  expect(getEventListeners(owner.signal, "abort")).toHaveLength(0);
  pending.resolve(Buffer.from([42]));
  await vi.advanceTimersByTimeAsync(1);
  expect(native.publish).toHaveBeenCalledOnce();
  expect(native.publish.mock.calls[0][0][7]).toBe(3);
});

test("worker exit discards queued replies and cancels the retry timer", async () => {
  const { router, native, worker, target, deliver } = channel();
  native.publish.mockReturnValue(false);
  await deliver(router.register(target, true));
  worker.abort();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(2);
  expect(native.publish).toHaveBeenCalledOnce();
});

test("a truncated operation stops the worker before invoking any callback", async () => {
  const { router, target, receive, stop, native, deliver } = channel();
  const id = router.register(target, true);
  await receive(Buffer.alloc(23));
  expect(target.abort).toHaveBeenCalledWith(new Error("Invalid worker operation"));
  await deliver(id);
  expect(target.run).not.toHaveBeenCalled();
  expect(native.publish).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
});

test("closing a listener interrupts a stalled callback and rejects late invocations", async () => {
  const { router, target, native, deliver } = channel();
  const owner = new AbortController();
  const pending = Promise.withResolvers<Uint8Array>();
  target.run.mockReturnValue(pending.promise);
  const id = router.register({ ...target, signal: owner.signal }, true);
  await deliver(id);
  await vi.advanceTimersByTimeAsync(100);
  expect(native.publish).not.toHaveBeenCalled();
  router.remove(id);
  owner.abort(new Error("released"));
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(native.publish).toHaveBeenCalledOnce();
  expect(Buffer.from(native.publish.mock.calls[0][0]).subarray(8).toString()).toBe("released");
  await deliver(id, 2n);
  expect(target.run).toHaveBeenCalledOnce();
  expect(Buffer.from(native.publish.mock.calls[1][0]).subarray(8).toString()).toBe("Listener closed");
  expect(target.abort).not.toHaveBeenCalled();
});

test("a callback rejection that cannot be stringified still releases the Go waiter", async () => {
  const { router, target, native, deliver, stop } = channel();
  const reason = Object.create(null);
  target.run.mockRejectedValueOnce(reason);
  await deliver(router.register(target, true));
  expect(target.abort).toHaveBeenCalledWith(reason);
  const reply = Buffer.from(native.publish.mock.calls[0][0]);
  expect(reply[7]).toBe(3);
  expect(reply.subarray(8).toString()).toBe("Callback failed");
  expect(stop).not.toHaveBeenCalled();
});

test("worker exit cancels a listener wait without publishing to the closed channel", async () => {
  const { router, native, worker, target, deliver } = channel();
  const pending = Promise.withResolvers<Uint8Array>();
  target.run.mockReturnValue(pending.promise);
  const id = router.register({ ...target, timeout: 100 }, true);
  await deliver(id);
  worker.abort();
  pending.resolve(Buffer.from([42]));
  await vi.advanceTimersByTimeAsync(0);
  expect(native.publish).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
