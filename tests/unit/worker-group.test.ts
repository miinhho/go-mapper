import { dirname, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { create, toBinary } from "@bufbuild/protobuf";
import { FieldDescriptorProto_Type, FileDescriptorProtoSchema } from "@bufbuild/protobuf/wkt";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkerModule } from "../../packages/go-content-mapper/src/contract.js";
import type { NativeClient } from "../../packages/go-content-mapper/src/platform/binding.js";
import { bindBundled, bindPrebuilt } from "../../packages/go-content-mapper/src/runtime/prebuilt.js";
import * as processManager from "../../packages/go-content-mapper/src/runtime/worker-process.js";
import { createWorkerGroup } from "../../packages/go-content-mapper/src/runtime/worker-session.js";

afterEach(() => {
  vi.restoreAllMocks();
});

// Both packages reuse every descriptor and export name. Echo the original
// request bytes so the response must be decoded with the matching local schema.
function echo(kind: "int32" | "string", names = ["Echo"]): WorkerModule {
  const type = kind === "int32" ? FieldDescriptorProto_Type.INT32 : FieldDescriptorProto_Type.STRING;
  const descriptor = create(FileDescriptorProtoSchema, {
    name: "worker.proto",
    package: "gomapper",
    syntax: "proto2",
    messageType: [
      { name: "Request", field: [{ name: "arg0", number: 1, type }] },
      { name: "Response", field: [{ name: "value", number: 1, type }] },
    ],
    service: [
      {
        name: "Worker",
        method: names.map((name) => ({
          name,
          inputType: ".gomapper.Request",
          outputType: ".gomapper.Response",
        })),
      },
    ],
  });
  return {
    schema: Buffer.from(toBinary(FileDescriptorProtoSchema, descriptor)).toString("base64"),
    signatures: names.map((name) => ({ name, params: [{ kind }], result: { kind } })),
    rules: {
      scalars: { int32: { family: "integer", bits: 32 }, string: { family: "string" } },
      nullable: [],
    },
  };
}

function fakeProcesses() {
  const exits: (() => void)[] = [];
  const calls: [number, number][] = [];
  const stop = vi.fn<processManager.WorkerSession["stop"]>(async () => {});
  const start = vi.spyOn(processManager, "startWorker").mockImplementation(async (_, connect, exit) => {
    const generation = exits.push(exit);
    const native: NativeClient = {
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
  await expect(Promise.all([numbers("Echo", [42]), words("Echo", ["다시"])])).resolves.toEqual([42, "다시"]);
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
    const url = pathToFileURL(binary);
    const defaults = { call: 3000, startup: 2000, shutdown: 1000 };
    const left = bind(url, echo("int32"), 0, defaults);
    const right = bind(url, echo("string"), 1, defaults);
    await expect(Promise.all([left("Echo", [7]), right("Echo", ["x"])])).resolves.toEqual([7, "x"]);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith(
      binary,
      expect.any(Function),
      expect.any(Function),
      mode === "bundled" ? dirname(binary) : undefined,
      defaults,
      expect.any(AbortSignal),
    );
    expect(calls).toEqual([
      [1, 0],
      [1, 1],
    ]);
  },
);
