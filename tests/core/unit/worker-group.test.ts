import { workerProtocol } from "../../../packages/go-content-mapper/src/contract.js";
import { dirname, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { create, createFileRegistry, fromBinary, toBinary } from "@bufbuild/protobuf";
import {
  FieldDescriptorProto_Label,
  FieldDescriptorProto_Type,
  FileDescriptorProtoSchema,
} from "@bufbuild/protobuf/wkt";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkerModule } from "../../../packages/go-content-mapper/src/contract.js";
import type { NativeClient } from "../../../packages/go-content-mapper/src/platform/binding.js";
import { createListener, withOptions } from "../../../packages/go-content-mapper/src/runtime/options.js";
import { bindBundled, bindPrebuilt } from "../../../packages/go-content-mapper/src/runtime/prebuilt.js";
import * as platform from "../../../packages/go-content-mapper/src/platform/platform.js";
import * as processManager from "../../../packages/go-content-mapper/src/runtime/worker-process.js";
import { createWorkerGroup } from "../../../packages/go-content-mapper/src/runtime/worker-session.js";

beforeEach(() => {
  vi.spyOn(platform, "nativeDirectory").mockReturnValue("installed");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// Both packages reuse every descriptor and export name. Echo the original
// request bytes so the response must be decoded with the matching local schema.
function echo(kind: "int32" | "string", names = ["Echo"]): WorkerModule {
  const type = kind === "int32" ? FieldDescriptorProto_Type.INT32 : FieldDescriptorProto_Type.STRING;
  const targets = (number: number) => ({
    name: "targets",
    number,
    type: FieldDescriptorProto_Type.UINT64,
    label: FieldDescriptorProto_Label.REPEATED,
  });
  const descriptor = create(FileDescriptorProtoSchema, {
    name: "worker.proto",
    package: "gomapper",
    syntax: "proto2",
    messageType: [
      { name: "Request", field: [{ name: "arg0", number: 1, type }] },
      { name: "EventsRequest", field: [{ name: "arg0", number: 1, type }, targets(2)] },
      { name: "ProgressRequest", field: [{ name: "arg1", number: 2, type }, targets(3)] },
      { name: "MixedRequest", field: [{ name: "arg1", number: 2, type }, targets(5)] },
      {
        name: "MixedResponse",
        nestedType: [
          { name: "Output0" },
          {
            name: "Output2",
            field: [
              { name: "field0", number: 1, type },
              { name: "field1", number: 2, type },
            ],
          },
          { name: "Output3", field: [{ name: "field0", number: 1, type }] },
          { name: "Output4", field: [{ name: "field0", number: 1, type }] },
        ],
      },
      {
        name: "Response",
        field: [{ name: "value", number: 1, type }],
        nestedType: [0, 1].map((i) => ({ name: "Output" + i, field: [{ name: "field0", number: 1, type }] })),
      },
    ],
    service: [
      {
        name: "Worker",
        method: names.map((name) => ({
          name,
          inputType: ".gomapper." + (["Progress", "Mixed", "Events"].includes(name) ? name : "") + "Request",
          outputType: name === "Mixed" ? ".gomapper.MixedResponse" : ".gomapper.Response",
        })),
      },
    ],
  });
  return {
    schema: Buffer.from(toBinary(FileDescriptorProtoSchema, descriptor)).toString("base64"),
    signatures: names.map((name) => ({ name, params: [{ kind }], result: { kind } })),
    rules: {
      scalars: { int32: { family: "integer", bits: 32 }, string: { family: "string" } },
      maxDepth: 128,
      maxRecursiveRecords: 65536,
      maxRecursiveSlots: 262144,
      maxRecursiveBytes: 67108864,
      nullable: [],
    },
  };
}

function fakeProcesses() {
  const exits: (() => void)[] = [];
  const calls: [number, number][] = [];
  const stop = vi.fn<() => Promise<void>>(async () => {});
  const start = vi.spyOn(processManager, "startWorker").mockImplementation(async (_, connect, exit) => {
    const generation = exits.push(exit);
    const native: NativeClient = {
      keepAlive: vi.fn<() => void>(),
      onOperation: vi.fn<() => void>(),
      publish: vi.fn<() => boolean>(),
      receive: vi.fn<() => undefined>(),
      send: async (index, input) => {
        calls.push([generation, index]);
        return { code: 0, data: Buffer.from(input) };
      },
      cancel() {},
      close() {},
    };
    return {
      signal: new AbortController().signal,
      startupMs: 0,
      callTimeoutMs: 10000,
      stop,
      send: connect(native),
    };
  });
  return { calls, exits, start, stop };
}

describe("worker reuse and shutdown", () => {
  test("late imports reuse a process and restart with the correct package and method offset", async () => {
    const { calls, exits, start, stop } = fakeProcesses();
    const group = createWorkerGroup(() => "worker");
    const words = group.bind(echo("string", ["Other", "Echo"]), 1);
    expect(group.bind(echo("string", ["Other", "Echo"]), 1)).toBe(words);
    await expect(words("Echo", [1])).rejects.toThrow("string");
    expect(start).not.toHaveBeenCalled();
    await expect(words("Echo", ["시작"])).resolves.toBe("시작");

    const numbers = group.bind(echo("int32"), 0);
    await expect(numbers("Echo", [0])).resolves.toBe(0);
    expect(start).toHaveBeenCalledOnce();
    exits[0]();
    await expect(Promise.all([numbers("Echo", [42]), words("Echo", ["다시"])])).resolves.toEqual([
      42,
      "다시",
    ]);
    exits[0]();
    expect((await group.start()).send).toBeDefined();
    expect(start).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([
      [1, 2],
      [1, 0],
      [2, 0],
      [2, 2],
    ]);

    await Promise.all([group.stop(), group.stop()]);
    expect(stop).toHaveBeenCalledOnce();
    await expect(numbers("Echo", [1])).rejects.toThrow("closed");
    await expect(words("Echo", ["x"])).rejects.toThrow("closed");
  });

  test("idle cleanup skips active calls and finishes before the next launch", async () => {
    const { start, stop, calls } = fakeProcesses();
    const group = createWorkerGroup(() => "worker");
    const echoNumber = group.bind(echo("int32"));
    const first = echoNumber("Echo", [1]);
    await group.releaseIdle();
    await expect(first).resolves.toBe(1);
    expect(stop).not.toHaveBeenCalled();

    const closed = Promise.withResolvers<void>();
    stop.mockReturnValueOnce(closed.promise);
    const cleanup = group.releaseIdle();
    expect(group.releaseIdle()).toBe(cleanup);
    const next = Promise.all([echoNumber("Echo", [2]), echoNumber("Echo", [3])]);
    await setImmediate();
    expect(stop).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
    closed.resolve();
    await expect(next).resolves.toEqual([2, 3]);
    expect(calls).toEqual([
      [1, 0],
      [2, 0],
      [2, 0],
    ]);
    await group.stop();
    expect(stop).toHaveBeenCalledTimes(2);
    await expect(echoNumber("Echo", [4])).rejects.toThrow("closed");
  });

  test("explicit close cancels a queued restart and waits for the retiring process", async () => {
    const { start, stop } = fakeProcesses();
    const group = createWorkerGroup(() => "worker");
    await group.start();
    const closed = Promise.withResolvers<void>();
    stop.mockReturnValueOnce(closed.promise);
    const cleanup = group.releaseIdle();
    const queued = group.start();
    expect(group.start()).toBe(queued);

    const stopped = group.stop();
    expect(group.stop()).toBe(stopped);
    await expect(Promise.race([stopped, setImmediate("pending")])).resolves.toBe("pending");

    closed.resolve();
    await expect(queued).rejects.toThrow("closed");
    await Promise.all([cleanup, stopped]);
    await expect(group.start()).rejects.toThrow("closed");
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("closing a ready group prevents calls waiting to resume from dispatching", async () => {
    const { calls } = fakeProcesses();
    const group = createWorkerGroup(() => "worker");
    const echoNumber = group.bind(echo("int32"));
    await group.start();
    const pending = echoNumber("Echo", [1]);
    const stopped = group.stop();
    await expect(pending).rejects.toThrow("closed");
    await stopped;
    expect(calls).toEqual([]);
  });
});

test("package offsets cannot alias existing methods or overflow the native method field", () => {
  const group = createWorkerGroup(() => "worker");
  const descriptor = echo("int32", ["Other", "Echo"]);
  group.bind(descriptor, 2);
  expect(() => group.bind(echo("string"), 2)).toThrow("Conflicting");
  expect(() => group.bind({ ...descriptor, signatures: descriptor.signatures.slice(1) }, 2)).toThrow(
    "Conflicting",
  );
  expect(() => group.bind({ ...descriptor, rules: { ...descriptor.rules, nullable: ["slice"] } }, 2)).toThrow(
    "Conflicting",
  );
  expect(typeof group.bind(echo("int32"), 0xffffffff)).toBe("function");
  expect(() => group.bind(descriptor, 1)).toThrow("Overlapping");
  for (const offset of [-1, 1.5, NaN, Infinity, 0xffffffff]) {
    expect(() => group.bind(descriptor, offset)).toThrow(RangeError);
  }
});

test.each([
  ["prebuilt", bindPrebuilt],
  ["bundled", bindBundled],
] as const)(
  "%s shares one launch and forwards its native directory and timeout settings",
  async (mode, bind) => {
    const { start, calls } = fakeProcesses();
    const binary = resolve("workers", mode);
    expect(() => Reflect.apply(bind, undefined, [pathToFileURL(binary), echo("int32"), 0, {}])).toThrow(
      "Rebuild",
    );
    expect(start).not.toHaveBeenCalled();
    const url = pathToFileURL(binary);
    const defaults = { call: 3000, startup: 2000, shutdown: 1000 };
    const left = bind(url, { ...echo("int32"), protocol: workerProtocol }, 0, defaults);
    const right = bind(url, { ...echo("string"), protocol: workerProtocol }, 1, defaults);
    await expect(Promise.all([left("Echo", [7]), right("Echo", ["x"])])).resolves.toEqual([7, "x"]);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith(
      { binary, native: mode === "bundled" ? dirname(binary) : "installed" },
      expect.any(Function),
      expect.any(Function),
      defaults,
      expect.any(AbortSignal),
    );
    expect(calls).toEqual([
      [1, 0],
      [1, 1],
    ]);
  },
);

function streamGroup(callbackKind = 1) {
  const controller = new AbortController();
  // A fake Go producer emits the next operation only after receiving a reply.
  let notify: () => void;
  let operation = 0;
  const module = echo("int32", ["Events", "Progress", "Unary", "Mixed"]);
  const descriptor = fromBinary(FileDescriptorProtoSchema, Buffer.from(module.schema, "base64"));
  const service = createFileRegistry(descriptor, () => undefined).getService("gomapper.Worker");
  if (!service) {
    throw new Error("Missing worker service");
  }
  const offset = 7;
  const request = (method: number, bytes: Uint8Array) =>
    fromBinary(service.methods[method - offset].input, bytes) as unknown as {
      arg1?: number;
      targets: bigint[];
    };
  const queue: Buffer[] = [];
  const replies = new Map<number, () => void>();
  const calls = new Map<object, () => void>();
  const first = vi.fn<() => Promise<typeof complete>>();
  const next = vi.fn<() => Promise<typeof complete>>();
  const native = {
    first,
    next,
    keepAlive: vi.fn<() => void>(),
    onOperation(fn: () => void) {
      notify = fn;
    },
    receive() {
      return queue.shift();
    },
    publish(frame: Buffer) {
      const op = frame.readUInt32LE();
      replies.get(op)?.();
      replies.delete(op);
      return true;
    },
    cancel: vi.fn<NativeClient["cancel"]>((pending: object) => calls.get(pending)?.()),
    send: vi.fn<NativeClient["send"]>((method, bytes) => {
      if (method === 9) {
        return Promise.resolve(complete);
      }
      const { targets } = request(method, bytes);
      if (targets.length !== module.signatures[method - offset].params.length + 1) {
        throw new Error("Invalid operation target count");
      }
      const pending = Promise.withResolvers<typeof complete>();
      calls.set(pending.promise, () => pending.reject(new Error("canceled")));
      const deliver = (reply: typeof complete) => {
        if (reply.code !== 2) {
          pending.resolve(reply);
          return;
        }
        const frame = Buffer.alloc(24);
        const slot = (reply as typeof complete & { slot?: number }).slot ?? (method === 7 ? 1 : 0);
        frame.writeUInt32LE(++operation);
        frame[7] = method === 7 || slot === 4 ? 4 : callbackKind;
        frame.writeBigUInt64LE(targets[slot], 8);
        replies.set(operation, () => {
          void next().then(deliver, pending.reject);
        });
        queue.push(Buffer.concat([frame, reply.data]));
        notify();
      };
      void first().then(deliver, pending.reject);
      return pending.promise;
    }),
    close: vi.fn<NativeClient["close"]>(),
  };
  const stop = vi.fn<() => Promise<void>>(async () => {});
  vi.spyOn(processManager, "startWorker").mockImplementation(async (_, connect) => ({
    signal: controller.signal,
    startupMs: 0,
    callTimeoutMs: 100,
    stop,
    send: connect(native),
  }));

  module.signatures[0].iterator = { kind: "int32" };
  module.signatures[0].result = { kind: "void" };
  const value = { kind: "int32" } as const;
  const optional = { kind: "pointer", element: value } as const;
  module.rules.nullable = ["pointer"];
  module.signatures[1].params.unshift({ kind: "callback", fields: [{ value }] });
  module.signatures[3] = {
    name: "Mixed",
    params: [
      { kind: "callback" },
      value,
      { kind: "callback", fields: [{ value }, { value }] },
      { kind: "callback", fields: [{ value: optional }] },
    ],
    iterator: optional,
    result: { kind: "void" },
  };
  const group = createWorkerGroup(() => "worker");
  const call = group.bind(module, offset);
  const events = () => call("Events", [1]) as AsyncIterableIterator<unknown>;
  const noop = () => {};
  const mixed = (tick: unknown = noop, pair: unknown = noop, optional: unknown = noop) =>
    call("Mixed", [tick, 3, pair, optional]) as AsyncIterableIterator<unknown>;
  return { controller, native, group, stop, call, events, mixed, request };
}

const item = (value: number) => ({ code: 2, data: Buffer.from([8, value]) });
const complete = { code: 0, data: Buffer.from([8, 42]) };

describe("subscription lifetime", () => {
  test("a slow subscriber holds its session without prefetching or blocking other calls", async () => {
    const { native, group, stop, call, events } = streamGroup();
    native.first.mockResolvedValue(item(1));
    native.next.mockResolvedValueOnce(item(2)).mockResolvedValueOnce(complete);
    const iterator = events();
    expect(native.first).not.toHaveBeenCalled();
    expect(await iterator.next()).toEqual({ done: false, value: 1 });
    expect(native.send).toHaveBeenCalledWith(7, expect.any(Uint8Array));
    await group.releaseIdle();
    expect(stop).not.toHaveBeenCalled();
    expect(await call("Unary", [2])).toBe(42);
    expect(native.next).not.toHaveBeenCalled();
    expect(await iterator.next()).toEqual({ done: false, value: 2 });
    expect(native.next).toHaveBeenCalledOnce();
    expect(await iterator.next()).toEqual({ done: true, value: undefined });
    expect(native.cancel).not.toHaveBeenCalled();
    await group.releaseIdle();
    expect(stop).toHaveBeenCalledOnce();
  });

  test("a lazy subscription keeps the cancellation context from its creation", async () => {
    const { native, events } = streamGroup();
    native.first.mockResolvedValue(item(1));
    const controller = new AbortController();
    const canceled = withOptions(events, { signal: controller.signal })();
    const independent = events();
    const reason = new Error("canceled before reading");
    controller.abort(reason);

    await expect(canceled.next()).rejects.toBe(reason);
    expect(native.send).not.toHaveBeenCalled();
    const read = withOptions(() => independent.next(), { signal: controller.signal });
    await expect(read()).resolves.toEqual({ done: false, value: 1 });
    await independent.return?.();
  });

  test("breaking iteration cancels only the matching request", async () => {
    const { native, events } = streamGroup();
    native.first.mockResolvedValue(item(1));
    native.next.mockResolvedValue(complete);
    const other = events();
    await other.next();
    for await (const value of events()) {
      expect(value).toBe(1);
      break;
    }
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.cancel.mock.calls[0][0]).toBe(native.send.mock.results[1].value);
    expect((await other.next()).done).toBe(true);
  });

  test("unsubscribe interrupts a pending read even after an eventless interval", async () => {
    vi.useFakeTimers();
    const { native, events } = streamGroup();
    const pending = Promise.withResolvers<typeof complete>();
    native.first.mockReturnValue(pending.promise);
    native.cancel.mockImplementation(() => pending.reject(new Error("canceled")));
    const iterator = withOptions(events, { timeout: { stream: false } })();
    const first = iterator.next();
    await vi.advanceTimersByTimeAsync(500);
    expect(native.cancel).not.toHaveBeenCalled();
    await expect(iterator.next()).rejects.toThrow("already pending");
    await iterator.return?.();
    expect((await first).done).toBe(true);
    expect(native.cancel).toHaveBeenCalledOnce();
  });

  test("abandoned subscriptions expire between reads and release their session", async () => {
    vi.useFakeTimers();
    const { native, events, group, stop } = streamGroup();
    native.first.mockResolvedValue(item(1));
    const iterator = events();
    await iterator.next();
    await vi.advanceTimersByTimeAsync(101);
    expect(native.cancel).toHaveBeenCalledOnce();
    await group.releaseIdle();
    expect(stop).toHaveBeenCalledOnce();
    await expect(iterator.next()).rejects.toMatchObject({ name: "TimeoutError" });
    expect((await iterator.next()).done).toBe(true);
  });
});

describe("progress callbacks", () => {
  test("progress waits for each callback before requesting another item or resolving", async () => {
    const { native, call } = streamGroup();
    native.first.mockResolvedValue(item(1));
    native.next.mockResolvedValueOnce(item(2)).mockResolvedValueOnce(complete);
    const ready = Promise.withResolvers<void>();
    const callback = vi.fn<(item: number) => Promise<void>>(() => ready.promise);
    const result = call("Progress", [callback, 4]);
    await setImmediate();
    expect(callback).toHaveBeenCalledWith(1);
    expect(native.next).not.toHaveBeenCalled();
    ready.resolve();
    expect(await result).toBe(42);
    expect(callback.mock.calls).toEqual([[1], [2]]);
    await expect(call("Progress", [null, 4])).rejects.toThrow("requires a callback at argument 1");
  });

  test("a rejected callback cancels the call without retiring the worker", async () => {
    const { native, call, stop } = streamGroup();
    native.first.mockResolvedValue(item(1));
    const error = Object.assign(new Error("failed"), { code: "GM_CLOSED" });
    await expect(
      call("Progress", [
        async () => {
          throw error;
        },
        1,
      ]),
    ).rejects.toBe(error);
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
  });

  test("worker shutdown interrupts a stalled callback", async () => {
    const { native, controller, call } = streamGroup();
    native.first.mockResolvedValue(item(1));
    const result = call("Progress", [() => new Promise(() => {}), 1]);
    await setImmediate();
    const error = new Error("stopped");
    controller.abort(error);
    await expect(result).rejects.toBe(error);
    expect(native.next).not.toHaveBeenCalled();
  });
  test("an unresponsive progress callback times out without requesting the next frame", async () => {
    vi.useFakeTimers();
    const { native, call } = streamGroup();
    native.first.mockResolvedValue(item(1));
    const pending = call("Progress", [() => new Promise(() => {}), 1]);
    const outcome = Promise.allSettled([pending]);
    await vi.advanceTimersByTimeAsync(101);
    expect(await outcome).toMatchObject([{ status: "rejected", reason: { name: "TimeoutError" } }]);
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.next).not.toHaveBeenCalled();
  });
});

describe("subscription errors and cancellation", () => {
  test("a Go error after an item rejects the next read", async () => {
    const { native, events } = streamGroup();
    native.first.mockResolvedValue(item(1));
    native.next.mockResolvedValueOnce({ code: 1, data: Buffer.from("failed") });
    const iterator = events();
    await iterator.next();
    await expect(iterator.next()).rejects.toThrow("failed");
    expect((await iterator.next()).done).toBe(true);
  });
  test("unsubscribe while building a shared worker does not block or cancel other callers", async () => {
    const { native } = streamGroup();
    const module = echo("int32", ["Events", "Unary"]);
    module.signatures[0].iterator = { kind: "int32" };
    module.signatures[0].result = { kind: "void" };
    const binary = Promise.withResolvers<string>();
    const group = createWorkerGroup(() => binary.promise);
    const call = group.bind(module);
    const iterator = call("Events", [1]) as AsyncIterableIterator<unknown>;
    const first = iterator.next();
    native.send.mockResolvedValue(complete);
    const other = call("Unary", [1]);
    await setImmediate();
    await iterator.return?.();
    expect((await first).done).toBe(true);
    binary.resolve("worker");
    expect(await other).toBe(42);
    expect(native.send.mock.calls.map(([method]) => method)).toEqual([1]);
  });
});
test("progress argument positions include the callback while request fields skip it", async () => {
  const { native, call, request } = streamGroup();
  const callback = () => {};
  await expect(call("Progress", [callback])).rejects.toThrow("Progress needs 2 arguments");
  await expect(call("Progress", [callback, "bad"])).rejects.toThrow("argument 2 must be int32");
  expect(native.first).not.toHaveBeenCalled();
  native.first.mockResolvedValue(complete);
  await call("Progress", [callback, 7]);
  const [method, bytes] = native.send.mock.calls[0];
  const { arg1, targets } = request(method, bytes);
  expect(arg1).toBe(7);
  expect(targets).toEqual([expect.any(BigInt), 0n, 0n]);
  expect(targets[0]).toBeGreaterThan(0n);
});

const operation = (slot: number, ...body: number[]) => ({ code: 2, slot, data: Buffer.from(body) });

describe("callbacks during iteration", () => {
  test("callbacks run in wire order before the next iterator value, including nulls", async () => {
    const { native, mixed } = streamGroup();
    native.first.mockResolvedValue(operation(0));
    native.next
      .mockResolvedValueOnce(operation(2, 8, 4, 16, 9))
      .mockResolvedValueOnce(operation(3))
      .mockResolvedValueOnce(operation(4))
      .mockResolvedValueOnce(operation(3, 8, 0))
      .mockResolvedValueOnce(operation(4, 8, 7))
      .mockResolvedValueOnce(complete);
    const ready = Promise.withResolvers<void>();
    const tick = vi.fn<() => Promise<void>>(() => ready.promise);
    const pair = vi.fn<(left: number, right: number) => void>();
    const optional = vi.fn<(value: number | null) => void>();
    const iterator = mixed(tick, pair, optional);
    const pending = iterator.next();
    await setImmediate();
    expect(tick.mock.calls).toEqual([[]]);
    expect(native.next).not.toHaveBeenCalled();
    ready.resolve();
    expect(await pending).toEqual({ done: false, value: null });
    expect(pair.mock.calls).toEqual([[4, 9]]);
    expect(optional.mock.calls).toEqual([[null]]);
    expect(await iterator.next()).toEqual({ done: false, value: 7 });
    expect(optional.mock.calls).toEqual([[null], [0]]);
    expect((await iterator.next()).done).toBe(true);
  });

  test("a handled callback rejection renews the stream deadline", async () => {
    vi.useFakeTimers();
    const { native, call } = streamGroup(5);
    native.first.mockResolvedValue(item(1));
    const completed = Promise.withResolvers<typeof complete>();
    native.next.mockReturnValue(completed.promise);
    const pending = Promise.withResolvers<void>();
    const result = call("Progress", [() => pending.promise, 4]);
    await vi.advanceTimersByTimeAsync(80);
    pending.reject(new Error("handled by Go"));
    await vi.advanceTimersByTimeAsync(40);
    expect(native.cancel).not.toHaveBeenCalled();
    completed.resolve(complete);
    expect(await result).toBe(42);
  });

  test("stream idle timeout resets when a callback arrives", async () => {
    vi.useFakeTimers();
    const { native, mixed } = streamGroup();
    const event = Promise.withResolvers<typeof complete>();
    native.first.mockReturnValue(event.promise);
    const iterator = mixed(() => new Promise(() => {}));
    const pending = Promise.allSettled([iterator.next()]);
    await vi.advanceTimersByTimeAsync(80);
    expect(native.cancel).not.toHaveBeenCalled();
    event.resolve(operation(0));
    await vi.advanceTimersByTimeAsync(80);
    expect(native.cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(21);
    expect(await pending).toMatchObject([{ status: "rejected", reason: { name: "TimeoutError" } }]);
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.next).not.toHaveBeenCalled();
    expect((await iterator.next()).done).toBe(true);
  });

  test("return interrupts a mixed callback and prevents later outputs", async () => {
    const { native, mixed } = streamGroup();
    native.first.mockResolvedValue(operation(0));
    const callback = vi.fn<() => Promise<void>>(() => new Promise(() => {}));
    const iterator = mixed(callback);
    const pending = iterator.next();
    await setImmediate();
    expect(callback).toHaveBeenCalledOnce();
    await iterator.return?.();
    expect((await pending).done).toBe(true);
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.next).not.toHaveBeenCalled();
  });

  test("a failed callback rejects the pending iterator read once", async () => {
    const { native, mixed } = streamGroup();
    native.first.mockResolvedValue(operation(4, 8, 1));
    native.next.mockResolvedValue(operation(2, 8, 2, 16, 3));
    const error = new Error("callback failed");
    const iterator = mixed(undefined, () => {
      throw error;
    });
    expect((await iterator.next()).value).toBe(1);
    await expect(iterator.next()).rejects.toBe(error);
    expect((await iterator.next()).done).toBe(true);
    expect(native.cancel).toHaveBeenCalledOnce();
  });

  test("an operation with an invalid kind rejects the pending read", async () => {
    const { native, mixed } = streamGroup(4);
    native.first.mockResolvedValue(operation(0));
    await expect(mixed().next()).rejects.toThrow("Unexpected callback operation");
    expect(native.cancel).toHaveBeenCalledOnce();
  });
});

describe("callback scope and listener lifetime", () => {
  test("callback options and reentry status end with their respective scopes", async () => {
    const { native, call } = streamGroup();
    native.first.mockResolvedValue(item(1));
    native.next.mockResolvedValue(complete);
    const after = Promise.withResolvers<void>();
    const late = Promise.withResolvers<unknown>();
    const outer = new AbortController();
    const progress = withOptions(
      () =>
        call("Progress", [
          async () => {
            await call("Unary", [1]);
            void after.promise.then(() => call("Unary", [2])).then(late.resolve, late.reject);
          },
          1,
        ]),
      { signal: outer.signal },
    );
    await progress();
    outer.abort();
    after.resolve();
    await expect(late.promise).resolves.toBe(42);
    expect(native.send.mock.calls.map((args) => args[2])).toEqual([undefined, true, undefined]);
  });

  test("wrapped callbacks keep the worker alive until close or worker exit", async () => {
    const { native, call, controller } = streamGroup();
    native.first.mockResolvedValue(complete);
    const listener = createListener();
    const other = createListener();
    const handler = listener.wrap((n: number) => n + 1);
    expect(handler(2)).toBe(3);
    await call("Progress", [handler, 1]);
    await call("Progress", [other.wrap(() => {}), 2]);
    expect(native.keepAlive.mock.calls).toEqual([[true]]);
    listener.close();
    listener.close();
    expect(await listener.closed).toStrictEqual({});
    expect(() => listener.wrap(() => {})).toThrow(expect.objectContaining({ name: "AbortError" }));
    expect(native.keepAlive).toHaveBeenCalledOnce();
    const reason = new Error("worker exited");
    controller.abort(reason);
    expect((await other.closed).error).toBe(reason);
    other.close();
    expect((await other.closed).error).toBe(reason);
  });

  test("failed registration releases a listener without closing its owner", async () => {
    const { native, call } = streamGroup();
    const listener = createListener();
    const wrapped = listener.wrap(() => {});
    native.first.mockRejectedValueOnce(new Error("registration failed")).mockResolvedValueOnce(complete);
    await expect(call("Progress", [wrapped, 1])).rejects.toThrow("registration failed");
    expect(native.keepAlive.mock.calls).toEqual([[true], [false]]);
    await call("Progress", [wrapped, 2]);
    listener.close();
    expect(native.keepAlive.mock.calls).toEqual([[true], [false], [true], [false]]);
  });
});
