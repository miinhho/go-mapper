import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { options, withOptions } from "../../../packages/go-content-mapper/src/runtime/options.js";
import { projectSettings } from "../../../packages/go-content-mapper/src/project/settings.js";
import { resolveWorkerSettings, timeoutDefaults } from "../../../packages/go-content-mapper/src/settings.js";

describe("timeout resolution and validation", () => {
  test("each timeout resolves independently from environment, project and built-in defaults", () => {
    const project = timeoutDefaults({ startup: 1, call: 200 });
    expect(resolveWorkerSettings(project, { GO_MAPPER_CALL_TIMEOUT_MS: "300" })).toEqual({
      concurrency: 32,
      startup: 1,
      call: 300,
      shutdown: 4000,
    });
    expect(resolveWorkerSettings(project, {})).toEqual({
      concurrency: 32,
      startup: 1,
      call: 200,
      shutdown: 4000,
    });
    expect(
      resolveWorkerSettings(
        {},
        {
          GO_MAPPER_STARTUP_TIMEOUT_MS: "100",
          GO_MAPPER_SHUTDOWN_TIMEOUT_MS: "2147483647",
        },
      ),
    ).toEqual({ concurrency: 32, startup: 100, call: 10000, shutdown: 2147483647 });
  });

  test.each(["", " 2", "0", "-1", "+1", "1.5", "1e3", "2147483648"])(
    "rejects invalid environment timeout %j even with a project default",
    (value) => {
      expect(() => resolveWorkerSettings({ call: 200 }, { GO_MAPPER_CALL_TIMEOUT_MS: value })).toThrow(
        "GO_MAPPER_CALL_TIMEOUT_MS",
      );
    },
  );

  test.each([0, -1, 1.2, NaN, Infinity, 2147483648, "100", null])(
    "rejects invalid project timeout %s",
    (value) => {
      expect(() => timeoutDefaults({ shutdown: value })).toThrow("go-content-mapper.timeout.shutdown");
    },
  );

  test.each([null, true, 3, "10", []])("rejects a non-object timeout section %j", (value) => {
    expect(() => timeoutDefaults(value)).toThrow("go-content-mapper.timeout must be an object");
  });
});

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "mapper-settings-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const manifest = join(root, "package.json");
  const configure = (config: unknown) => writeFile(manifest, JSON.stringify({ "go-content-mapper": config }));
  return { root, manifest, configure };
}

describe("project settings", () => {
  test("resolves isolation relative to the nearest manifest and respects package boundaries", async () => {
    const { root, manifest, configure } = await workspace();
    const jobs = join(root, "src", "jobs");
    await mkdir(jobs, { recursive: true });
    await configure({ isolate: ["./src/jobs", "src/jobs/"], timeout: { call: 100 } });
    expect(projectSettings(jobs)).toEqual({
      manifest,
      isolate: new Set([jobs]),
      worker: { call: 100 },
    });

    const nested = join(root, "src", "package.json");
    await writeFile(nested, "{}");
    expect(projectSettings(jobs)).toEqual({ manifest: nested, isolate: new Set(), worker: {} });
    expect(projectSettings(join(root, "node_modules", "dependency"))).toEqual({
      manifest: undefined,
      isolate: new Set(),
      worker: {},
    });
  });

  test("reports invalid project settings at their source", async () => {
    const { root, configure } = await workspace();
    for (const [config, message] of [
      [null, "must be an object"],
      [{ timeout: [] }, "go-content-mapper.timeout must be an object"],
      [{ timeout: { constructor: 100 } }, "Unknown setting go-content-mapper.timeout.constructor"],
      [{ timeout: { call: 0 } }, "go-content-mapper.timeout.call"],
      [{ isolate: "src" }, "go-content-mapper.isolate must be an array"],
      [{ isolate: [root] }, "package.json-relative directories"],
      [{ isolate: ["package.json"] }, "Missing go-content-mapper.isolate directory"],
    ] as const) {
      await configure(config);
      expect(() => projectSettings(root)).toThrow(message);
    }
  });

  test("project stream and worker limits can be overridden independently", async () => {
    const { root, configure } = await workspace();
    await configure({ timeout: { stream: false }, concurrency: 1 });
    const settings = projectSettings(root).worker;
    expect(settings).toEqual({ stream: false, concurrency: 1 });
    expect(resolveWorkerSettings(settings, { GO_MAPPER_CONCURRENCY: "128" })).toMatchObject({
      stream: false,
      concurrency: 128,
    });
    expect(resolveWorkerSettings(settings, { GO_MAPPER_STREAM_TIMEOUT_MS: "15" })).toMatchObject({
      stream: 15,
      concurrency: 1,
    });
    expect(
      resolveWorkerSettings(settings, { GO_MAPPER_CONCURRENCY: "128", GO_MAPPER_STREAM_TIMEOUT_MS: "15" }),
    ).toMatchObject({ stream: 15, concurrency: 128 });
    for (const concurrency of [0, 1.5, 129, "2", null]) {
      await configure({ concurrency });
      expect(() => projectSettings(root)).toThrow("go-content-mapper.concurrency");
    }
    expect(() => timeoutDefaults({ stream: 0 })).toThrow("timeout.stream");
    expect(resolveWorkerSettings(settings, {})).toMatchObject({ concurrency: 1, stream: false });
    for (const limit of ["0", "129", " 2", "2 ", "1e2", "+2", "2.5"]) {
      expect(() => resolveWorkerSettings(settings, { GO_MAPPER_CONCURRENCY: limit })).toThrow(
        "GO_MAPPER_CONCURRENCY",
      );
    }
  });
});

test("withOptions snapshots validated call and stream deadlines", () => {
  const timeout = { call: 100, stream: false as const };
  const read = withOptions(() => options.getStore()?.timeout, { timeout });
  timeout.call = 0;
  expect(read()).toEqual({ call: 100, stream: false });
  expect(withOptions(() => options.getStore()?.timeout, { timeout: { stream: 250 } })()).toEqual({
    stream: 250,
  });
  expect(() => withOptions(read, { timeout })).toThrow("withOptions.timeout.call");
  const projectOnly = { call: 100, startup: 1 };
  expect(() => withOptions(read, { timeout: projectOnly })).toThrow("withOptions.timeout.startup");
});
