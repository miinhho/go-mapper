import { createDevelopmentSession } from "../../../packages/go-content-mapper/src/development/session.js";
import { withOptions } from "../../../packages/go-content-mapper/src/runtime/options.js";
import { spawn } from "node:child_process";
import * as workspace from "../../../packages/go-content-mapper/src/compiler/workspace.js";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  bind,
  closeWorkers,
  watcher,
} from "../../../packages/go-content-mapper/src/adapters/node/binding.js";
import * as analyzer from "../../../packages/go-content-mapper/src/compiler/analyze.js";
import * as builder from "../../../packages/go-content-mapper/src/compiler/worker-build.js";
import * as platform from "../../../packages/go-content-mapper/src/platform/platform.js";
import * as processManager from "../../../packages/go-content-mapper/src/runtime/worker-process.js";
import { realpathSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";

vi.mock("node:child_process", { spy: true });

afterEach(async () => {
  await closeWorkers();
  vi.restoreAllMocks();
});

function fixture(iterator = false, initial: Promise<void | Error> = Promise.resolve()) {
  // bind resolves real paths. The mocked watcher supplies all revision changes.
  const path = realpathSync(join(import.meta.dirname, "../../fixtures/lifecycle/api.go"));
  const directory = dirname(path);
  let version = 0;
  let notify: (() => void) | undefined;
  const watch = vi.spyOn(watcher, "watchRevision").mockImplementation((_, invalidate) => {
    notify = invalidate;
    return {
      ready: version === 0 ? initial : Promise.resolve(),
      cancel() {
        if (notify === invalidate) {
          notify = undefined;
        }
      },
    };
  });
  const change = () => {
    version++;
    notify?.();
  };
  const dependencies = { directories: [directory], files: [path], embedDirectories: [] };
  const module: analyzer.RuntimeRevision["module"] = {
    package: "fixture",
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
    stamp: String(version),
    module: { ...module, names: ["Run"], stamp: String(version) },
  });
  const analyze = vi.spyOn(analyzer, "analyzeForWatch").mockImplementation(revision);
  const remove = vi.fn<() => Promise<void>>(async () => {});
  const build = vi
    .spyOn(builder, "buildWorker")
    .mockResolvedValue({ remove, binary: "worker", buildMs: 1, binaryBytes: 2 });
  vi.spyOn(platform, "nativeDirectory").mockReturnValue("installed");
  const start = vi.spyOn(processManager, "startWorker").mockImplementation(async () => ({
    send: async () => undefined,
    signal: new AbortController().signal,
    startupMs: 3,
    callTimeoutMs: 10_000,
    stop: async () => {},
  }));

  return { change, watch, analyze, build, start, remove, revision, call: bind({ path, ...revision() }) };
}

describe("worker retirement", () => {
  test("idle cleanup waits for callers but ignores a failed unused watch", async () => {
    const { revision, remove } = fixture();
    const session = createDevelopmentSession({ defaults: () => ({}) });
    const pending = Promise.withResolvers<void>();
    vi.spyOn(session.watcher, "watchRevision")
      .mockReturnValueOnce({ ready: Promise.resolve(new Error("unused")), cancel() {} })
      .mockReturnValueOnce({ ready: pending.promise, cancel() {} });
    try {
      session.bind({ ...revision(), file: join("unused", "other.go") });
      const call = session.bind(revision())("Run", []);
      expect(session.resetIfIdle()).toBeUndefined();
      pending.resolve();
      await call;
      await session.resetIfIdle();
      expect(remove).toHaveBeenCalledOnce();
    } finally {
      await session.close();
    }
  });

  test("concurrent closes wait for the same worker artifact cleanup", async () => {
    const { call, remove } = fixture();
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
    const { call, change, analyze, build, start, remove } = fixture();
    const removeOld = vi.fn<() => Promise<void>>(async () => {});
    build.mockResolvedValueOnce({ remove: removeOld, binary: "old", buildMs: 1, binaryBytes: 2 });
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
    change();
    await Promise.all([call("Run", []), call("Run", [])]);
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(2);
    expect(removeOld).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    response.resolve();
    await pending;
    await vi.waitFor(() => expect(removeOld).toHaveBeenCalledOnce());
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("builds and imports across revisions", () => {
  test("a failed shared build can be retried on the same revision", async () => {
    const { call, build } = fixture();
    build.mockRejectedValueOnce(new Error("build failed"));

    const attempts = await Promise.allSettled([call("Run", []), call("Run", [])]);
    expect(attempts.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(build).toHaveBeenCalledOnce();

    await call("Run", []);
    expect(build).toHaveBeenCalledTimes(2);
  });

  test("existing and new imports share one worker after a source edit", async () => {
    const { call, change, revision, analyze, build } = fixture();
    await call("Run", []);
    change();
    const updated = revision();
    analyze.mockReturnValue(updated);

    await call("Run", []);
    const reimported = bind({ path: updated.file, ...updated });
    await reimported("Run", []);

    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(2);
  });

  test("moving an export to a sibling file invalidates only the old import", async () => {
    const { call, change, revision, analyze, build } = fixture();
    change();
    const updated = revision();
    const moved = realpathSync(join(import.meta.dirname, "../../fixtures/lifecycle/helper.go"));
    updated.module.signatures[0].file = moved;
    analyze.mockReturnValue(updated);

    await expect(call("Run", [])).rejects.toThrow("Go export changed: Run");
    expect(build).not.toHaveBeenCalled();
    const reimported = bind({ path: moved, ...updated });
    await expect(reimported("Run", [])).resolves.toBeUndefined();
    expect(build).toHaveBeenCalledOnce();
  });
});

describe("iterator bindings after reload", () => {
  test("an iterator selects its revision on first read after a reload", async () => {
    const { call, change, analyze, build, remove } = fixture(true);
    const events = () => call("Run", []) as AsyncIterableIterator<unknown>;
    const dormant = events();
    change();
    await events().next();
    await expect(dormant.next()).resolves.toEqual({ done: true, value: undefined });
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
  });

  test("an iterator import reports the original analysis error on reload", async () => {
    const { call, change, analyze, build } = fixture(true);
    change();
    analyze.mockImplementationOnce(() => {
      throw new Error("invalid Go source");
    });
    await expect((call("Run", []) as AsyncIterableIterator<unknown>).next()).rejects.toThrow(
      "invalid Go source",
    );
    expect(build).not.toHaveBeenCalled();
  });

  test("a deleted iterator fails before starting a worker", async () => {
    const { call, change, analyze, revision, build } = fixture(true);
    change();
    const updated = revision();
    updated.module.signatures = [];
    analyze.mockReturnValue(updated);
    await expect((call("Run", []) as AsyncIterableIterator<unknown>).next()).rejects.toThrow(
      "Go export changed: Run",
    );
    expect(build).not.toHaveBeenCalled();
  });

  test.each([true, false])("reload preserves the imported call shape (iterator %s)", async (iterator) => {
    const { call, change, analyze, revision, build } = fixture(iterator);
    change();
    const updated = revision();
    updated.module.rules.scalars = { string: { family: "string" } };
    updated.module.signatures[0].iterator = iterator ? undefined : { kind: "string" };
    analyze.mockReturnValue(updated);
    const invocation = call("Run", []);
    expect("next" in invocation).toBe(iterator);
    const result = iterator ? (invocation as AsyncIterableIterator<unknown>).next() : invocation;
    await expect(result).rejects.toThrow("Go export changed: Run");
    expect(build).not.toHaveBeenCalled();
  });
});

test("a failed watch reports the registration error and allows the next call to retry", async () => {
  const { call, build, watch } = fixture(false, Promise.resolve(new Error("cannot watch sources")));
  await expect(call("Run", [])).rejects.toThrow("cannot watch sources");
  expect(build).not.toHaveBeenCalled();

  watch.mockReturnValueOnce({ ready: Promise.resolve(), cancel() {} });
  await call("Run", []);
  expect(build).toHaveBeenCalledOnce();
});

describe("edits during analysis and compilation", () => {
  test("a stale initial scan discards unstarted work and concurrent callers share the next build", async () => {
    const scan = Promise.withResolvers<void>();
    const { call, build, change, watch, analyze } = fixture(false, scan.promise);
    const pending = call("Run", []);
    expect(build).not.toHaveBeenCalled();
    change();
    expect(analyze).not.toHaveBeenCalled();
    scan.resolve();
    await Promise.all([pending, call("Run", [])]);
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
    expect(watch).toHaveBeenCalledTimes(2);
    await call("Run", []);
    expect(watch).toHaveBeenCalledTimes(2);
  });

  test("a stale compiler result retries once per revision without overlapping builds", async () => {
    const { call, build, change, start, analyze } = fixture();
    const first = Promise.withResolvers<builder.WorkerArtifact>();
    build.mockReturnValueOnce(first.promise);
    const pending = call("Run", []);
    await vi.waitFor(() => expect(build).toHaveBeenCalledOnce());
    change();
    const next = call("Run", []);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(build).toHaveBeenCalledOnce();
    first.reject(new builder.StaleRevisionError("changed"));
    await Promise.all([pending, next]);
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
  });

  test("an edit followed by a revert discards a successful build before any caller can use it", async () => {
    const { call, build, change, start, analyze, revision } = fixture();
    // The source stamp has returned to its original value by the next analysis.
    analyze.mockReturnValue(revision());
    const first = Promise.withResolvers<builder.WorkerArtifact>();
    const remove = vi.fn<() => Promise<void>>(async () => {});
    build.mockReturnValueOnce(first.promise);
    const pending = call("Run", []);
    await vi.waitFor(() => expect(build).toHaveBeenCalledOnce());
    change();
    const next = call("Run", []);
    first.resolve({ binary: "obsolete", remove, buildMs: 1, binaryBytes: 2 });

    await Promise.all([pending, next]);
    expect(remove).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(2);
    expect(start.mock.calls.map(([{ binary }]) => binary)).toEqual(["worker"]);
    await closeWorkers();
    expect(remove).toHaveBeenCalledOnce();
  });

  test("closing during an invalidated build cleans the artifact without restarting", async () => {
    const { call, build, change, start, analyze } = fixture();
    const first = Promise.withResolvers<builder.WorkerArtifact>();
    const remove = vi.fn<() => Promise<void>>(async () => {});
    build.mockReturnValueOnce(first.promise);
    const pending = call("Run", []);
    await vi.waitFor(() => expect(build).toHaveBeenCalledOnce());
    change();
    const closed = closeWorkers();
    first.resolve({ binary: "obsolete", remove, buildMs: 1, binaryBytes: 2 });

    await Promise.all([expect(pending).rejects.toThrow("closed"), closed]);
    expect(remove).toHaveBeenCalledOnce();
    expect(analyze).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});

describe("watch registration and diagnostics", () => {
  test("a canceled caller leaves the pending repair available to the other caller", async () => {
    const { call, revision, watch, change, analyze, build, start } = fixture();
    change();
    const input = revision();
    analyze.mockReturnValueOnce({
      file: input.file,
      stamp: input.stamp,
      dependencies: input.module.dependencies,
      diagnostic: "incomplete source",
    });
    const saved = Promise.withResolvers<void>();
    watch.mockReturnValueOnce({ ready: saved.promise, cancel() {} });
    const controller = new AbortController();
    const canceled = withOptions(call, { signal: controller.signal })("Run", []);
    const other = call("Run", []);
    controller.abort();
    await expect(canceled).rejects.toBe(controller.signal.reason);
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).not.toHaveBeenCalled();
    watch.mock.calls[1][1]();
    saved.resolve();
    await other;
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();
  });

  test("a fix during watch registration replaces the diagnostic before the host can cache it", async () => {
    const { revision, build } = fixture();
    const fixed = revision();
    const broken = {
      file: fixed.file,
      stamp: "broken",
      dependencies: fixed.module.dependencies,
      diagnostic: "invalid sibling",
    };
    const analyze = vi.spyOn(analyzer, "analyzeForWatch").mockReturnValueOnce(broken).mockReturnValue(fixed);
    const invalidate = vi.fn<(directory: string) => void>();
    const session = createDevelopmentSession({ defaults: () => ({}), invalidate });
    const scan = Promise.withResolvers<void>();
    const watch = vi
      .spyOn(session.watcher, "watchRevision")
      .mockReturnValueOnce({ ready: scan.promise, cancel() {} })
      .mockReturnValue({ ready: Promise.resolve(), cancel() {} });
    try {
      const pending = session.prepare(fixed.file);
      watch.mock.calls[0][1]();
      scan.resolve();
      expect((await pending).module).toBe(fixed.module);
      expect(analyze).toHaveBeenCalledTimes(2);
      expect(invalidate).toHaveBeenCalledExactlyOnceWith(dirname(fixed.file));
      expect(build).not.toHaveBeenCalled();
    } finally {
      await session.close();
    }
  });

  test("failed imports share a subscription and old bindings cannot launch a worker for them", async () => {
    const { revision, build } = fixture();
    const input = revision();
    const session = createDevelopmentSession({ defaults: () => ({}) });
    const watch = vi.spyOn(session.watcher, "watchRevision").mockImplementation(() => ({
      ready: Promise.resolve(),
      cancel() {},
    }));
    vi.spyOn(analyzer, "analyzeForWatch").mockReturnValue({
      file: input.file,
      stamp: "broken",
      dependencies: input.module.dependencies,
      diagnostic: "invalid sibling",
    });
    try {
      const call = session.bind(input);
      watch.mock.calls[0][1]();
      await expect(session.prepare(input.file)).rejects.toThrow("invalid sibling");
      await expect(session.prepare(input.file)).rejects.toThrow("invalid sibling");
      await expect(call("Run", [])).rejects.toThrow("invalid sibling");
      expect(watch).toHaveBeenCalledTimes(2);
      expect(build).not.toHaveBeenCalled();
    } finally {
      await session.close();
    }
  });
});

describe("invalidation before watch events", () => {
  test("a stale compiler result invalidates the host once even before the watch event", async () => {
    const { build, revision } = fixture();
    const invalidate = vi.fn<(directory: string) => void>();
    const session = createDevelopmentSession({ defaults: () => ({}), invalidate });
    const watch = vi.spyOn(session.watcher, "watchRevision").mockImplementation(() => ({
      ready: Promise.resolve(),
      cancel() {},
    }));
    try {
      const input = revision();
      const call = session.bind(input);
      build.mockRejectedValueOnce(new builder.StaleRevisionError("changed"));
      await call("Run", []);
      expect(invalidate).toHaveBeenCalledExactlyOnceWith(dirname(input.file));
      watch.mock.calls[0][1]();
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally {
      await session.close();
    }
  });

  test("a stale build also invalidates the revision before the watch event arrives", async () => {
    const { call, build, analyze, start } = fixture();
    build.mockRejectedValueOnce(new builder.StaleRevisionError("changed"));
    await Promise.all([call("Run", []), call("Run", [])]);
    expect(analyze).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
  });
});

describe("watcher recovery and cancellation", () => {
  test("an empty dependency waits past registration for the write or the diagnostic deadline", async () => {
    const { watch, revision } = fixture();
    watch.mockRestore();
    const { file, stamp, module } = revision();
    await using directory = await mkdtempDisposable(join(tmpdir(), "mapper-save-"));
    const dependency = join(directory.path, "empty.go");
    await writeFile(dependency, "");
    const input = {
      file,
      stamp,
      diagnostic: "empty dependency",
      dependencies: { ...module.dependencies, files: [file, dependency] },
    };

    const { ChildProcess } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const child = Object.assign(new ChildProcess(), { stdin: new PassThrough(), stdout: new PassThrough() });
    vi.spyOn(workspace, "analyzer").mockReturnValue("analyzer");
    vi.spyOn(workspace, "goEnvironment").mockReturnValue(process.env);
    vi.mocked(spawn).mockReturnValueOnce(child);
    vi.useFakeTimers();
    try {
      const invalidate = vi.fn<() => void>();
      const repaired = watcher.watchRevision(input, invalidate);
      const persistent = watcher.watchRevision(input, invalidate);
      const settled = vi.fn<() => void>();
      void repaired.ready.then(settled);
      void persistent.ready.then(settled);
      child.stdout.write('{"id":1,"ready":true}\n{"id":2,"ready":true}\n');
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).not.toHaveBeenCalled();
      child.stdout.write('{"id":1}\n');
      await repaired.ready;
      expect(invalidate).toHaveBeenCalledOnce();
      expect(settled).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(300);
      expect(settled).toHaveBeenCalledTimes(2);
      expect(invalidate).toHaveBeenCalledOnce();
      persistent.cancel();

      // The write is visible on disk but the watcher has not delivered it.
      const delayed = watcher.watchRevision(input, invalidate);
      child.stdout.write('{"id":3,"ready":true}\n');
      await writeFile(dependency, "package fixed\n");
      await vi.advanceTimersByTimeAsync(300);
      await delayed.ready;
      expect(invalidate).toHaveBeenCalledTimes(2);
      delayed.cancel();
      child.stdout.write('{"id":3}\n');
      expect(invalidate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      child.emit("close", 0, null);
    }
  });

  test("watcher loss retires all affected revisions and the next registration starts a new watcher", async () => {
    const { revision, watch } = fixture();
    watch.mockRestore();
    vi.spyOn(workspace, "analyzer").mockReturnValue("analyzer");
    vi.spyOn(workspace, "goEnvironment").mockReturnValue(process.env);
    const childProcess = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const children: import("node:child_process").ChildProcess[] = [];
    const launch = vi.mocked(spawn).mockImplementation(() => {
      const child = childProcess.spawn(
        process.execPath,
        [
          "-e",
          `
     require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
       const {id,file,dependencies,stamp}=JSON.parse(line);
       if (!file) return;
       const valid = stamp === "0" && dependencies?.files?.[0] === file;
       console.log(JSON.stringify(valid ? {id,ready:true} : {id,error:"cannot watch"}));
     });
   `,
        ],
        { windowsHide: true },
      );
      children.push(child);
      return child;
    });
    try {
      const invalidate = vi.fn<() => void>();
      const { file, stamp, module } = revision();
      const input = { file, stamp, dependencies: module.dependencies };
      const a = watcher.watchRevision(input, invalidate);
      const b = watcher.watchRevision(input, invalidate);
      const broken = watcher.watchRevision({ ...input, file: "broken" }, invalidate);
      await expect(broken.ready).resolves.toEqual(new Error("cannot watch"));
      expect(invalidate).not.toHaveBeenCalled();
      const canceled = watcher.watchRevision(input, invalidate);
      canceled.cancel();
      await expect(Promise.all([a.ready, b.ready, canceled.ready])).resolves.toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(children).toHaveLength(1);
      children[0].kill();
      await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
      const replacement = watcher.watchRevision(input, invalidate);
      await expect(replacement.ready).resolves.toBeUndefined();
      expect(children).toHaveLength(2);
      replacement.cancel();
      await watcher.closeWatcher();
      expect(children[1].exitCode).toBe(0);
      expect(invalidate).toHaveBeenCalledTimes(2);
    } finally {
      launch.mockRestore();
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
        }
      }
    }
  });

  test("aborting a call during the first scan leaves the shared registration usable", async () => {
    const scan = Promise.withResolvers<void>();
    const { call, build, watch } = fixture(false, scan.promise);
    const canceled = new AbortController();
    const result = withOptions(call, { signal: canceled.signal })("Run", []);
    const reason = new Error("skip");
    canceled.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(build).not.toHaveBeenCalled();
    scan.resolve();
    await call("Run", []);
    expect(watch).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
  });
});

test("repeated stale compiler results stop retrying and preserve the last diagnostic", async () => {
  const { call, build } = fixture();
  const failure = new builder.StaleRevisionError("input changed during build");
  build.mockRejectedValue(failure);
  await expect(call("Run", [])).rejects.toBe(failure);
  expect(build).toHaveBeenCalledTimes(3);
});
