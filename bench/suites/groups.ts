import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

import type { Sampling } from "../core/runner.ts";
import type { Report } from "../core/report.ts";

const packages = ["left", "right", "jobs"];
const node = process.env.JS_BINARY__NODE_BINARY ?? process.execPath;

async function prepare(root: string) {
  await writeFile(
    join(root, "go.mod"),
    "module github.com/miinhho/go-mapper/bench/fixture/groups\n\ngo 1.26.0\n",
  );
  await mkdir(join(root, "pool"));
  await copyFile(new URL("../fixture/groups/pool/pool.go", import.meta.url), join(root, "pool/pool.go"));
  await copyFile(new URL("../fixture/groups/app.mjs", import.meta.url), join(root, "app.mjs"));
  for (const name of packages) {
    await mkdir(join(root, name));
    await copyFile(new URL("../fixture/groups/api.go", import.meta.url), join(root, name, "api.go"));
  }
}

async function compile(root: string, mode: "shared" | "isolated", samples: Report["samples"]) {
  const isolated = mode === "isolated";
  const config = isolated ? { "go-content-mapper": { isolate: packages } } : {};
  await writeFile(join(root, "package.json"), JSON.stringify(config));
  const outdir = join(root, mode);
  await build({
    absWorkingDir: root,
    entryPoints: ["app.mjs"],
    format: "esm",
    platform: "node",
    bundle: true,
    outExtension: { ".js": ".mjs" },
    assetNames: "worker-[hash]",
    outdir,
    plugins: [goModulePlugin()],
  });

  const expected = isolated ? packages.length : 1;
  const prefix = "groups." + mode;
  const files = await readdir(outdir);
  const workers = files.filter((file) => file.startsWith("worker-"));
  assert.equal(workers.length, expected);

  async function bytes(names: string[]) {
    const sizes = await Promise.all(names.map((name) => stat(join(outdir, name))));
    return sizes.reduce((total, file) => total + file.size, 0);
  }
  samples[prefix + ".executables.bytes"] = [await bytes(workers)];
  samples[prefix + ".deployment.bytes"] = [await bytes(files)];

  return (record: boolean) => {
    // A fresh Node process ensures no worker, cached client or session survives a trial.
    const result = JSON.parse(
      execFileSync(node, [join(outdir, "app.mjs")], {
        cwd: outdir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 30_000,
      }),
    );
    assert.equal(result.processes, expected);
    assert.equal(result.pools, expected);
    if (record) {
      (samples[prefix + ".processes"] ??= []).push(result.processes);
      (samples[prefix + ".poolCreations"] ??= []).push(result.pools);
      (samples[prefix + ".firstBatch.ns"] ??= []).push(result.firstBatchNs);
      (samples[prefix + ".cpuBatch.wall.ns"] ??= []).push(result.wall);
      if (process.platform === "linux") {
        (samples[prefix + ".cpuBatch.running.ns"] ??= []).push(result.running);
        (samples[prefix + ".cpuBatch.runqueueWait.ns"] ??= []).push(result.wait);
        (samples[prefix + ".rss.bytes"] ??= []).push(result.rss);
        (samples[prefix + ".pss.bytes"] ??= []).push(result.pss);
      }
    }
  };
}

export async function groups({ warmup, rounds }: Sampling) {
  const root = await mkdtemp(join(tmpdir(), "go-mapper-groups-"));
  const samples: Report["samples"] = {};
  try {
    await prepare(root);
    const shared = await compile(root, "shared", samples);
    const isolated = await compile(root, "isolated", samples);
    for (let i = -warmup; i < rounds; i++) {
      for (const measure of i % 2 ? [isolated, shared] : [shared, isolated]) {
        measure(i >= 0);
      }
    }
    return samples;
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
