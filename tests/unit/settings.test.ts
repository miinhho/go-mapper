import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { projectSettings } from "../../packages/go-content-mapper/src/build/settings.js";
import { resolveTimeouts, timeoutDefaults } from "../../packages/go-content-mapper/src/settings.js";

test("each timeout resolves independently from environment, project and built-in defaults", () => {
  const project = timeoutDefaults({ startup: 1, call: 200 });
  expect(resolveTimeouts(project, { GO_MAPPER_CALL_TIMEOUT_MS: "300" })).toEqual({
    startup: 1,
    call: 300,
    shutdown: 4000,
  });
  expect(resolveTimeouts(project, {})).toEqual({ startup: 1, call: 200, shutdown: 4000 });
  expect(
    resolveTimeouts(
      {},
      {
        GO_MAPPER_STARTUP_TIMEOUT_MS: "100",
        GO_MAPPER_SHUTDOWN_TIMEOUT_MS: "2147483647",
      },
    ),
  ).toEqual({ startup: 100, call: 10000, shutdown: 2147483647 });
});

test.each(["", " 2", "0", "-1", "+1", "1.5", "1e3", "2147483648"])(
  "rejects invalid environment timeout %j even with a project default",
  (value) => {
    expect(() => resolveTimeouts({ call: 200 }, { GO_MAPPER_CALL_TIMEOUT_MS: value })).toThrow(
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

async function workspace() {
  const root = await mkdtemp(join(await realpath(tmpdir()), "mapper-settings-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const manifest = join(root, "package.json");
  const configure = (config: unknown) => writeFile(manifest, JSON.stringify({ "go-content-mapper": config }));
  return { root, manifest, configure };
}

test("resolves isolation relative to the nearest manifest and respects package boundaries", async () => {
  const { root, manifest, configure } = await workspace();
  const jobs = join(root, "src", "jobs");
  await mkdir(jobs, { recursive: true });
  await configure({ isolate: ["./src/jobs", "src/jobs/"], timeout: { call: 100 } });
  expect(projectSettings(jobs)).toEqual({
    manifest,
    isolate: new Set([jobs]),
    timeout: { call: 100 },
  });

  const nested = join(root, "src", "package.json");
  await writeFile(nested, "{}");
  expect(projectSettings(jobs)).toEqual({ manifest: nested, isolate: new Set(), timeout: {} });
  expect(projectSettings(join(root, "node_modules", "dependency"))).toEqual({
    manifest: undefined,
    isolate: new Set(),
    timeout: {},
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
