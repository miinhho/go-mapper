import { mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { build as bundle } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

async function application() {
  const project = await consumer();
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
    await put(
      `src/${name}/api.go`,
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
  await put(
    "src/main.ts",
    `import * as left from "./left/api.go";
import * as right from "./right/api.go";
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
  return project;
}

test.each(["prebuilt", "esbuild"])(
  "%s groups packages and isolates only the configured worker",
  async (mode) => {
    const { directory, put, read, build, run, tsc } = await application();
    const prebuilt = mode === "prebuilt";
    const output = join(directory, "dist");
    const deploy = join(directory, "deploy");
    await mkdir(deploy);

    async function publish(name: string, workers: number) {
      if (prebuilt) {
        tsc();
        build();
      } else {
        await bundle({
          absWorkingDir: directory,
          entryPoints: ["src/main.ts"],
          platform: "node",
          format: "esm",
          bundle: true,
          assetNames: "worker-[hash]",
          outdir: output,
          plugins: [goModulePlugin()],
        });
      }
      const files = await readdir(prebuilt ? join(output, ".go") : output);
      expect(files.filter((file) => file.startsWith("worker-"))).toHaveLength(workers);
      await rename(output, join(deploy, name));
    }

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
    const start = (name: string) =>
      JSON.parse(
        run([...(prebuilt ? ["--import", "go-content-mapper/prebuilt"] : []), name + "/main.js"], deploy),
      );

    const shared = start("shared");
    const pid = shared.pids[0];
    expect(pid).toBeGreaterThan(0);
    expect(shared.pids).toEqual([pid, pid, pid]);
    expect(shared.after).toEqual(shared.pids);
    expect(shared.calls).toEqual(["left:1", "right:2", "jobs:3", "right:4", "jobs:5"]);

    const isolated = start("isolated");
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
