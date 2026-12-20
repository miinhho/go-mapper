import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { WorkerBuild, type LinkWorker } from "../../../packages/go-content-mapper/dist/worker-build/index.js";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test.runIf(process.platform === "win32")("worker isolation matches Windows directory aliases", async () => {
  const { directory, put } = await goProject();
  await put("jobs/api.go", "package jobs\nfunc Run() {}\n");
  const build = new WorkerBuild({ isolate: new Set([join(directory, "JOBS")]), worker: {} }, [
    join(directory, "jobs/api.go"),
    join(directory, "api.go"),
  ]);
  const ids = new Set<string>();
  for (const name of ["jobs/api.go", "api.go"]) {
    await build.module(join(directory, name), ({ id }) => {
      ids.add(id);
      return { kind: "relative", path: "./worker.exe" };
    });
  }
  expect(ids.size).toBe(2);
});

test("bindings requested in reverse order route to the same compiled methods", async () => {
  const { directory, put } = await goProject();
  const files = ["left", "right"].map((name) => join(directory, name, "api.go"));
  await put("left/api.go", "package api\nfunc Value() int32 { return 1 }\n");
  await put("right/api.go", "package api\nfunc Value() int32 { return 2 }\n");
  const build = new WorkerBuild({ isolate: new Set(), worker: {} }, files);
  const workers = new Map<string, string>();
  const link: LinkWorker = ({ id, extension }) => {
    const path = "./worker" + extension;
    workers.set(id, path);
    return { kind: "relative", path };
  };
  await put("right.mjs", (await build.module(files[1], link)).contents);
  await put("left.mjs", (await build.module(files[0], link)).contents);
  expect(workers.size).toBe(1);
  const [[id, path]] = workers;
  await writeFile(join(directory, path), await build.compile(id), { mode: 0o755 });
  await put(
    "main.mjs",
    'import * as left from "./left.mjs";\nimport * as right from "./right.mjs";\nconsole.log(await left.Value(), await right.Value());',
  );
  const result = runNode(["main.mjs"], { cwd: directory });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("1 2");
});

describe("source tracking", () => {
  test("constant modules track their sources without requesting a worker", async () => {
    const { directory, put } = await goProject();
    const file = join(directory, "values/status.go");
    await put("values/status.go", "package values\nconst Status = 42\n");
    const build = new WorkerBuild({ isolate: new Set(), worker: {} }, [file]);
    const link = () => {
      throw new Error("unexpected worker for constants");
    };
    const source = await build.module(file, link);
    expect(source.contents).toContain("export const Status = 42;");
    expect(source.watchFiles).toContain(file);
    expect(source.watchDirs).toContain(await realpath(join(directory, "values")));
    await put("values/status.go", "package values\nconst Status = 43\n");
    await expect(build.module(file, link)).rejects.toThrow("Go sources changed");
  });

  test("a new Go source invalidates both pending bindings and worker compilation", async () => {
    const { directory, put } = await goProject();
    const file = join(directory, "api.go");
    const settings = { isolate: new Set<string>(), worker: {} };
    const build = new WorkerBuild(settings, [file]);
    let worker = "";
    const link: LinkWorker = ({ id }) => {
      worker = id;
      return { kind: "relative", path: "./worker" };
    };
    await build.module(file, link);

    await put("extra.go", "package fixture\nfunc Extra() int32 { return 1 }\n");
    await expect(build.module(file, link)).rejects.toThrow("Go sources changed between imports");
    await expect(build.compile(worker)).rejects.toThrow("sources changed while building");

    const fresh = new WorkerBuild(settings, [file]);
    expect((await fresh.module(file, link)).contents).toContain("Extra");
  });
});
