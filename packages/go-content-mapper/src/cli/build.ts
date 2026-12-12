#!/usr/bin/env node
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { goModulePlugin } from "../adapters/esbuild.js";
import { checkEntry } from "./check-entry.js";
import { publishBundle } from "./publish-bundle.js";

async function buildApp(entry: string, outDir: string, project?: string) {
  const input = await realpath(resolve(entry));
  const tsconfig = await checkEntry(input, project);
  const { outputFiles } = await build({
    entryPoints: { app: input },
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    write: false,
    outdir: outDir,
    tsconfig,
    outExtension: { ".js": ".mjs" },
    assetNames: "worker-[hash]",
    plugins: [goModulePlugin()],
  });
  await publishBundle(outDir, outputFiles);
  console.log(join(outDir, "app.mjs"));
}

const usage = "Usage: go-content-mapper build <entry.ts> [--project <tsconfig>] [--out-dir <directory>]";
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "out-dir": { type: "string", default: "dist" },
      project: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
  } else if (positionals[0] === "build" && positionals.length === 2) {
    await buildApp(positionals[1], resolve(values["out-dir"]), values.project);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
