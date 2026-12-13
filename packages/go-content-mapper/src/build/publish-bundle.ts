import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { existingFiles, install, stageAssets, verifyAssets } from "./assets.js";
import { basename, dirname, join, relative } from "node:path";
import type { OutputFile } from "esbuild";
import { cleanup, withBundleLock } from "./bundle-lock.js";
import { libraryName } from "../platform/platform.js";

const bundleFormat = "go-content-mapper/bundle";
const marker = ".go-mapper-build";
const workerAsset = /^worker-[A-Z0-9]{8}(?:\.exe)?$/;

function isRuntimeAsset(name: string) {
  return workerAsset.test(name) || name === "mapper.node" || name === libraryName;
}

async function hasPreviousBundle(directory: string) {
  const occupied = new Error(`Bundle output contains files Go Content Mapper does not manage: ${directory}`);
  const files = await existingFiles(directory, occupied);
  if (!files) {
    return false;
  }
  if (!files.length) {
    return true;
  }
  if (!files.includes("app.mjs") || !files.includes(marker)) {
    throw occupied;
  }

  const assets = files.filter((name) => name !== "app.mjs" && name !== marker);
  const text = await readFile(join(directory, marker), "utf8");
  if (text === "go-content-mapper\n") {
    throw new Error("Bundle has no asset hashes. Select a clean output directory: " + directory);
  }

  const manifest = JSON.parse(text);
  if (manifest?.format !== bundleFormat || !assets.every(isRuntimeAsset)) {
    throw occupied;
  }

  await verifyAssets(directory, ["app.mjs", ...assets], manifest.hashes, occupied);
  return true;
}

async function recover(previous: string, destination: string, scratch: string) {
  try {
    if (!(await hasPreviousBundle(previous))) {
      return;
    }
    if (!(await hasPreviousBundle(destination))) {
      await rename(previous, destination);
      return;
    }

    // Only a completed installation can supersede the backup. An empty
    // directory is a valid build target but isn't evidence of an install.
    if (!(await readdir(destination)).includes("app.mjs")) {
      throw new Error("Output directory is empty, manual recovery required");
    }

    await rename(previous, join(scratch, "superseded"));
  } catch (error) {
    throw new Error(`Cannot recover previous bundle at ${previous}: ${String(error)}`, { cause: error });
  }
}

export async function publishBundle(outDir: string, files: readonly OutputFile[]) {
  if (outDir === dirname(outDir)) {
    throw new Error("Bundle output cannot be a filesystem root");
  }

  const outputs = new Map(files.map((file) => [relative(outDir, file.path), file.contents]));
  if (outputs.size !== files.length || !outputs.has("app.mjs")) {
    throw new Error("Unexpected application bundle outputs");
  }

  for (const name of outputs.keys()) {
    if (name !== "app.mjs" && !isRuntimeAsset(name)) {
      throw new Error("Unexpected application bundle output " + name);
    }
  }

  await mkdir(dirname(outDir), { recursive: true });
  const parent = await realpath(dirname(outDir));
  const destination = join(parent, basename(outDir));
  const lock = destination + ".go-mapper-lock";
  const scratch = await mkdtemp(join(parent, ".go-mapper-"));
  const next = join(scratch, "next");

  try {
    await stageAssets(next, outputs, marker, bundleFormat);
    await withBundleLock(lock, async (previous, interrupted) => {
      if (interrupted) {
        await recover(previous, destination, scratch);
      }

      const replaced = await hasPreviousBundle(destination);
      await install(next, destination, replaced ? previous : undefined);
      if (replaced) {
        await cleanup(previous, () => rename(previous, join(scratch, "retired")));
      }
    });
  } finally {
    await cleanup(scratch, () => rm(scratch, { recursive: true, force: true }));
  }
}
