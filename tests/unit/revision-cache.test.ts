import { withOptions } from "../../packages/go-content-mapper/src/runtime/options.js";
import { spawn } from "node:child_process";
import * as workspace from "../../packages/go-content-mapper/src/compiler/workspace.js";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { bind, closeWorkers } from "../../packages/go-content-mapper/src/adapters/node/binding.js";
import * as analyzer from "../../packages/go-content-mapper/src/compiler/analyze.js";
import * as builder from "../../packages/go-content-mapper/src/compiler/worker-build.js";
import * as watcher from "../../packages/go-content-mapper/src/adapters/node/watch.js";
import * as processManager from "../../packages/go-content-mapper/src/runtime/worker-process.js";
import { goProject } from "../support/go-project.js";

vi.mock("node:child_process", { spy: true });

afterEach(async () => {
  await closeWorkers();
  vi.restoreAllMocks();
});

async function fixture(iterator = false, initial: Promise<void | Error> = Promise.resolve()) {
  const { directory, put: write } = await goProject();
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
  async function put(name: string, content: string) {
    await write(name, content);
    change();
  }
  const path = join(directory, "api.go");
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
    module: { ...module, names: ["Run"], stamp: String(version), watchFiles: [path], watchDirs: [directory] },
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

  return { change, watch, put, analyze, build, start, remove, revision, call: bind({ path, ...revision() }) };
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

test("existing and new imports share one worker after a source edit", async () => {
  const { call, put, revision, analyze, build } = await fixture();
  await call("Run", []);
  await put("api.go", "package fixture\nfunc Run() {}\n");
  const updated = revision();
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

test("a failed watch reports the registration error and allows the next call to retry", async () => {
  const { call, build, watch } = await fixture(false, Promise.resolve(new Error("cannot watch sources")));
  await expect(call("Run", [])).rejects.toThrow("cannot watch sources");
  expect(build).not.toHaveBeenCalled();

  watch.mockReturnValueOnce({ ready: Promise.resolve(), cancel() {} });
  await call("Run", []);
  expect(build).toHaveBeenCalledOnce();
});

test("a stale initial scan discards unstarted work and concurrent callers share the next build", async () => {
  const scan = Promise.withResolvers<void>();
  const { call, build, change, watch, analyze } = await fixture(false, scan.promise);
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
  const { call, build, change, start, analyze } = await fixture();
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
  const { call, build, change, start, analyze, revision } = await fixture();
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
  expect(start.mock.calls.map(([binary]) => binary)).toEqual(["worker"]);
  await closeWorkers();
  expect(remove).toHaveBeenCalledOnce();
});

test("closing during an invalidated build cleans the artifact without restarting", async () => {
  const { call, build, change, start, analyze } = await fixture();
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

test("a stale build also invalidates the revision before the watch event arrives", async () => {
  const { call, build, analyze, start } = await fixture();
  build.mockRejectedValueOnce(new builder.StaleRevisionError("changed"));
  await Promise.all([call("Run", []), call("Run", [])]);
  expect(analyze).toHaveBeenCalledOnce();
  expect(build).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledOnce();
});

test("watcher loss retires all affected revisions and the next registration starts a new watcher", async () => {
  const { revision, watch } = await fixture();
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
       const {id,file}=JSON.parse(line);
       if(file) console.log(JSON.stringify(file==="broken" ? {id,error:"cannot watch"} : {id,ready:true}));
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
    const a = watcher.watchRevision(revision(), invalidate);
    const b = watcher.watchRevision(revision(), invalidate);
    const broken = watcher.watchRevision({ ...revision(), file: "broken" }, invalidate);
    await expect(broken.ready).resolves.toEqual(new Error("cannot watch"));
    expect(invalidate).not.toHaveBeenCalled();
    const canceled = watcher.watchRevision(revision(), invalidate);
    canceled.cancel();
    await Promise.all([a.ready, b.ready]);
    expect(children).toHaveLength(1);
    children[0].kill();
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2));
    const replacement = watcher.watchRevision(revision(), invalidate);
    await replacement.ready;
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
  const { call, build, watch } = await fixture(false, scan.promise);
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

test("repeated stale compiler results stop retrying and preserve the last diagnostic", async () => {
  const { call, build } = await fixture();
  const failure = new builder.StaleRevisionError("input changed during build");
  build.mockRejectedValue(failure);
  await expect(call("Run", [])).rejects.toBe(failure);
  expect(build).toHaveBeenCalledTimes(3);
});
