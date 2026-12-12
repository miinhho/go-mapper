#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { goModulePlugin } from "../adapters/esbuild.js";

async function publish(destination: string, bytes: Uint8Array, mode: number) {
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { mode, flag: "wx" });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function buildApp(entry: string, outDir: string) {
  const workers = new Map<string, Uint8Array>();
  const { outputFiles } = await build({
    entryPoints: [resolve(entry)],
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    write: false,
    outfile: "app.mjs",
    plugins: [goModulePlugin({ emitWorker: (name, bytes) => { workers.set(name, bytes); } })],
  });
  if (outputFiles.length !== 1) throw new Error("Expected a single Node application bundle");
  await mkdir(outDir, { recursive: true });
  for (const [name, bytes] of workers) await publish(join(outDir, name), bytes, 0o755);
  const app = join(outDir, "app.mjs");
  await publish(app, outputFiles[0].contents, 0o644);
  console.log(app);
}

const usage = "Usage: go-content-mapper build <entry.ts> [--out-dir <directory>]";
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "out-dir": { type: "string", default: "dist" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(usage);
  } else if (positionals[0] === "build" && positionals.length === 2) {
    await buildApp(positionals[1], resolve(values["out-dir"]));
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
