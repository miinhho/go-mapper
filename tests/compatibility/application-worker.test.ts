import { chmod, lstat, mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { build as bundle } from "esbuild";
import { build as viteBuild } from "vite";
import { expect, onTestFinished, test } from "vitest";
import { consumer } from "../support/consumer.js";

async function makeReadOnly(directory: string) {
  const files = await readdir(directory, { recursive: true });
  const modes = new Map<string, number>();
  onTestFinished(async () => {
    for (const [path, mode] of modes) {
      await chmod(path, mode);
    }
  });

  for (const file of ["", ...files]) {
    const path = join(directory, file);
    const entry = await lstat(path);
    if (!entry.isSymbolicLink()) {
      modes.set(path, entry.mode);
      await chmod(path, entry.mode & ~0o222);
    }
  }
}

async function application(mode: string, { readOnly = false } = {}) {
  const project = await consumer(readOnly ? "isolated" : "consumer");
  if (readOnly) {
    await makeReadOnly(join(project.directory, "node_modules/go-content-mapper"));
  }
  const { put } = project;
  await put(
    "src/state/state.go",
    `package state

import "sync/atomic"

var count atomic.Int32

func Next() int32 { return count.Add(1) }
`,
  );

  // Same package declaration and API, different import paths and implementations.
  for (const name of ["left", "right", "jobs"]) {
    // Neither private package's parent is allowed to import the other.
    const directory = name === "jobs" ? name : name + "/internal/api";
    await put(
      `src/${directory}/api.go`,
      `package api

import (
  "os"
  "strconv"

  "example.org/service/src/state"
)

func PID() int32 { return int32(os.Getpid()) }
func Next() string { return "${name}:" + strconv.Itoa(int(state.Next())) }
func Crash() { os.Exit(17) }
`,
    );
  }

  async function compile() {
    if (mode === "prebuilt") {
      project.tsc();
      project.build();
    } else if (mode === "vite") {
      await viteBuild({
        configFile: false,
        logLevel: "error",
        root: project.directory,
        plugins: [await project.vitePlugin()],
        build: { ssr: "src/main.ts" },
      });
    } else {
      await bundle({
        absWorkingDir: project.directory,
        entryPoints: ["src/main.ts"],
        platform: "node",
        format: "esm",
        bundle: true,
        assetNames: "worker-[hash]",
        outdir: "dist",
        plugins: [await project.goModulePlugin()],
      });
    }
  }

  function start(entry: string, cwd = project.directory) {
    const args = mode === "prebuilt" ? ["--import", "go-content-mapper/prebuilt"] : [];
    return project.run([...args, entry], cwd);
  }

  return { ...project, compile, start };
}

test.each([
  ["prebuilt", ".go"],
  ["esbuild", "."],
  ["vite", "go"],
])(
  "%s groups unrelated internal packages and isolates only the configured worker",
  async (mode, workerDirectory) => {
    // The installed CLI must build without modifying its bundled runtime.
    const { directory, put, read, compile, start } = await application(mode, {
      readOnly: mode === "prebuilt" && process.platform !== "win32",
    });

    const output = join(directory, "dist");
    const deploy = join(directory, "deploy");
    await mkdir(deploy);

    async function publish(name: string, workers: number) {
      await compile();
      const files = await readdir(join(output, workerDirectory));
      expect(files.filter((file) => file.startsWith("worker-"))).toHaveLength(workers);
      await rename(output, join(deploy, name));
    }

    await put(
      "src/main.ts",
      `import * as left from "./left/internal/api/api.go";
import * as right from "./right/internal/api/api.go";
import * as jobs from "./jobs/api.go";

const pids = [await left.PID(), await right.PID(), await jobs.PID()];
const calls = [await left.Next(), await right.Next(), await jobs.Next()];
let rejected = false;
if (pids[2] !== pids[0]) {
  try {
    await jobs.Crash();
  } catch {
    rejected = true;
  }
}
const after = [await left.PID(), await right.PID(), await jobs.PID()];
calls.push(await right.Next(), await jobs.Next());
console.log(JSON.stringify({ pids, calls, rejected, after }));
`,
    );
    await publish("shared", 1);
    const manifest = await read("package.json");
    await put(
      "package.json",
      JSON.stringify({
        ...JSON.parse(manifest),
        "go-content-mapper": { isolate: ["./src/jobs"] },
      }),
    );
    await publish("isolated", 2);

    // The deployed app needs neither the original sources nor the build configuration.
    await put("package.json", manifest);
    await rename(join(directory, "src"), join(directory, "saved-sources"));
    await put("deploy/package.json", JSON.stringify({ type: "module" }));
    const shared = JSON.parse(start("shared/main.js", deploy));
    const pid = shared.pids[0];
    expect(pid).toBeGreaterThan(0);
    expect(shared.pids).toEqual([pid, pid, pid]);
    expect(shared.after).toEqual(shared.pids);
    expect(shared.calls).toEqual(["left:1", "right:2", "jobs:3", "right:4", "jobs:5"]);

    const isolated = JSON.parse(start("isolated/main.js", deploy));
    const [primary, , jobs] = isolated.pids;
    expect(isolated.pids).toEqual([primary, primary, jobs]);
    expect(jobs).not.toBe(primary);
    expect(isolated.rejected).toBe(true);
    const restarted = isolated.after[2];
    expect(isolated.after).toEqual([primary, primary, restarted]);
    expect([primary, jobs]).not.toContain(restarted);
    expect(isolated.calls).toEqual(["left:1", "right:2", "jobs:1", "right:3", "jobs:1"]);
  },
);

test.each(["prebuilt", "esbuild"])("%s bindings survive repeated beforeExit events", async (mode) => {
  const { put, compile, start } = await application(mode);
  await put(
    "src/main.ts",
    `import { PID as left } from "./left/internal/api/api.go";
import { PID as right } from "./right/internal/api/api.go";

async function sample() {
  const calls = Array.from({ length: 32 }, (_, i) => i % 2 ? left() : right());
  console.log(JSON.stringify(await Promise.all(calls)));
}

await sample();
let remaining = 2;
process.on("beforeExit", () => {
  if (remaining-- > 0) {
    setImmediate(sample);
  }
});
`,
  );
  await compile();
  const samples = start("dist/main.js").split("\n");
  expect(samples).toHaveLength(3);
  for (const sample of samples) {
    const pids: number[] = JSON.parse(sample);
    expect(pids[0]).toBeGreaterThan(0);
    expect(pids).toEqual(Array(32).fill(pids[0]));
    expect(() => process.kill(pids[0], 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
});
