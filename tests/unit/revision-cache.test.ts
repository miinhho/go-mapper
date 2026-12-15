import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { bind, closeWorkers } from "../../packages/go-content-mapper/src/adapters/node/binding.js";
import * as analyzer from "../../packages/go-content-mapper/src/compiler/analyze.js";
import * as builder from "../../packages/go-content-mapper/src/compiler/worker-build.js";
import { packageStamp } from "../../packages/go-content-mapper/src/compiler/sources.js";
import * as processManager from "../../packages/go-content-mapper/src/runtime/worker-process.js";
import { goProject } from "../support/go-project.js";

afterEach(async () => {
  await closeWorkers();
  vi.restoreAllMocks();
});

async function fixture(iterator = false) {
  const { directory, put } = await goProject();
  const path = join(directory, "api.go");
  const dependencies = { directories: [directory], files: [path], embedDirectories: [] };
  const module: analyzer.RuntimeRevision["module"] = {
    package: "fixture",
    worker: "",
    workspace: "",
    schema: "",
    dependencies,
    rules: {
      scalars: {},
      maxDepth: 128,
      maxRecursiveRecords: 65536,
      maxRecursiveSlots: 262144,
      maxRecursiveBytes: 67108864,
      nullable: [],
    },
    signatures: [{ name: "Run", file: path, params: [], result: { kind: "void" } }],
  };
  if (iterator) {
    module.rules.scalars = { string: { family: "string" } };
    module.signatures[0].iterator = { kind: "string" };
  }
  const revision = () => ({
    file: path,
    stamp: packageStamp(path, dependencies),
    module: { ...module, names: ["Run"] },
  });
  const analyze = vi.spyOn(analyzer, "analyzeRevision").mockImplementation(revision);
  const remove = vi.fn<() => Promise<void>>(async () => {});
  const build = vi
    .spyOn(builder, "buildWorker")
    .mockResolvedValue({ remove, binary: "worker", buildMs: 1, binaryBytes: 2 });
  const start = vi.spyOn(processManager, "startWorker").mockImplementation(async () => ({
    send: async () => undefined,
    signal: new AbortController().signal,
    startupMs: 3,
    callTimeoutMs: 10_000,
    stop: async () => {},
  }));

  return { put, analyze, build, start, remove, revision, call: bind({ path, ...revision() }) };
}

test("concurrent closes wait for the same worker artifact cleanup", async () => {
  const { call, remove } = await fixture();
  await call("Run", []);
  const cleanup = Promise.withResolvers<void>();
  remove.mockReturnValueOnce(cleanup.promise);
  const first = closeWorkers();
  const finished = vi.fn<() => void>();
  const second = closeWorkers().then(finished);

  try {
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
    expect(finished).not.toHaveBeenCalled();
  } finally {
    cleanup.resolve();
    await Promise.all([first, second]);
  }
  expect(remove).toHaveBeenCalledOnce();
});

test("replaced workers are retained until their last call completes", async () => {
  const { call, put, analyze, build, start, remove } = await fixture();
  const response = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  start.mockResolvedValueOnce({
    startupMs: 0,
    callTimeoutMs: 10_000,
    signal: new AbortController().signal,
    stop: async () => {},
    send: () => {
      sent.resolve();
      return response.promise;
    },
  });

  const pending = call("Run", []);
  await sent.promise;
  await put("new.go", "package fixture\n");
  await Promise.all([call("Run", []), call("Run", [])]);
  expect(analyze).toHaveBeenCalledOnce();
  expect(build).toHaveBeenCalledTimes(2);
  expect(remove).not.toHaveBeenCalled();

  response.resolve();
  await pending;
  await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce());
});

test("a failed shared build can be retried on the same revision", async () => {
  const { call, build } = await fixture();
  build.mockRejectedValueOnce(new Error("build failed"));

  const attempts = await Promise.allSettled([call("Run", []), call("Run", [])]);
  expect(attempts.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(build).toHaveBeenCalledOnce();

  await call("Run", []);
  expect(build).toHaveBeenCalledTimes(2);
});

test("renaming a module keeps existing and new imports on one package worker", async () => {
  const { call, put, revision, analyze, build } = await fixture();
  await call("Run", []);
  await put("go.mod", "module new.example/fixture\ngo 1.26.0\n");
  const updated = revision();
  updated.module.package = "new.example/fixture";
  analyze.mockReturnValue(updated);

  await call("Run", []);
  const reimported = bind({ path: updated.file, ...updated });
  await reimported("Run", []);

  expect(analyze).toHaveBeenCalledOnce();
  expect(build).toHaveBeenCalledTimes(2);
});

test("moving an export to a sibling file invalidates only the old import", async () => {
  const { call, put, revision, analyze, build } = await fixture();
  await put("moved.go", "package fixture\nfunc Run() {}\n");
  const updated = revision();
  const moved = join(dirname(updated.file), "moved.go");
  updated.module.signatures[0].file = moved;
  analyze.mockReturnValue(updated);

  await expect(call("Run", [])).rejects.toThrow("Go export changed: Run");
  expect(build).not.toHaveBeenCalled();
  const reimported = bind({ path: moved, ...updated });
  await expect(reimported("Run", [])).resolves.toBeUndefined();
  expect(build).toHaveBeenCalledOnce();
});

test("an iterator selects its revision on first read after a reload", async () => {
  const { call, put, analyze, build, remove } = await fixture(true);
  const events = () => call("Run", []) as AsyncIterableIterator<unknown>;
  const dormant = events();
  await put("new.go", "package fixture\n");
  await events().next();
  await expect(dormant.next()).resolves.toEqual({ done: true, value: undefined });
  expect(analyze).toHaveBeenCalledOnce();
  expect(build).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
});

test("an iterator import reports the original analysis error on reload", async () => {
  const { call, put, analyze, build } = await fixture(true);
  await put("new.go", "package fixture\n");
  analyze.mockImplementationOnce(() => {
    throw new Error("invalid Go source");
  });
  await expect((call("Run", []) as AsyncIterableIterator<unknown>).next()).rejects.toThrow(
    "invalid Go source",
  );
  expect(build).not.toHaveBeenCalled();
});

test("a deleted iterator fails before starting a worker", async () => {
  const { call, put, analyze, revision, build } = await fixture(true);
  await put("new.go", "package fixture\n");
  const updated = revision();
  updated.module.signatures = [];
  analyze.mockReturnValue(updated);
  await expect((call("Run", []) as AsyncIterableIterator<unknown>).next()).rejects.toThrow(
    "Go export changed: Run",
  );
  expect(build).not.toHaveBeenCalled();
});

test.each([true, false])("reload preserves the imported call shape (iterator %s)", async (iterator) => {
  const { call, put, analyze, revision, build } = await fixture(iterator);
  await put("new.go", "package fixture\n");
  const updated = revision();
  updated.module.rules.scalars = { string: { family: "string" } };
  updated.module.signatures[0].iterator = iterator ? undefined : { kind: "string" };
  analyze.mockReturnValue(updated);
  const invocation = call("Run", []);
  await expect("next" in invocation ? invocation.next() : invocation).rejects.toThrow(
    "Go export changed: Run",
  );
  expect(build).not.toHaveBeenCalled();
});
