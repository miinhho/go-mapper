import { mkdir, realpath } from "node:fs/promises";
import { type OutputFormat, publishAssets, type Asset } from "../publication/assets.js";
import { basename, dirname, join, relative } from "node:path";
import type { OutputFile } from "esbuild";

const bundleFormat = "go-content-mapper/bundle";
const marker = ".go-mapper-build";
const workerAsset = /^worker-[A-Z0-9]{8}(?:\.exe)?$/;

function isRuntimeAsset(name: string) {
  return workerAsset.test(name) || name === "mapper.node";
}

const output: OutputFormat = {
  marker,
  format: bundleFormat,
  allowEmpty: true,
  occupied: (directory) => "Bundle output contains files Go Content Mapper does not manage: " + directory,
  valid: (names) =>
    names.includes("app.mjs") && names.every((name) => name === "app.mjs" || isRuntimeAsset(name)),
};

export async function publishBundle(outDir: string, files: readonly OutputFile[]) {
  if (outDir === dirname(outDir)) {
    throw new Error("Bundle output cannot be a filesystem root");
  }

  const outputs = new Map<string, Asset>();
  for (const { path, contents } of files) {
    const name = relative(outDir, path);
    if (name !== "app.mjs" && !isRuntimeAsset(name)) {
      throw new Error("Unexpected application bundle output " + name);
    }
    outputs.set(name, { contents, executable: workerAsset.test(name) });
  }
  if (outputs.size !== files.length || !outputs.has("app.mjs")) {
    throw new Error("Unexpected application bundle outputs");
  }

  await mkdir(dirname(outDir), { recursive: true });
  const parent = await realpath(dirname(outDir));
  const destination = join(parent, basename(outDir));
  await publishAssets(
    {
      destination,
      lock: destination + ".go-mapper-lock",
      ...output,
    },
    outputs,
  );
}
