import { mkdir, readFile, realpath } from "node:fs/promises";
import { existingFiles, publishAssets, verifyAssets } from "./assets.js";
import { basename, dirname, join, relative } from "node:path";
import type { OutputFile } from "esbuild";

const bundleFormat = "go-content-mapper/bundle";
const marker = ".go-mapper-build";
const workerAsset = /^worker-[A-Z0-9]{8}(?:\.exe)?$/;

function isRuntimeAsset(name: string) {
  return workerAsset.test(name) || name === "mapper.node";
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
  let manifest: { format?: unknown; hashes?: unknown } | null;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new Error(occupied.message, { cause: error });
  }
  // Only accept an old shared library when its hash is in the previous manifest.
  const legacy = new Set(["libgomapper_ipc.so", "libgomapper_ipc.dylib", "gomapper_ipc.dll"]);
  if (
    manifest?.format !== bundleFormat ||
    !assets.every((name) => isRuntimeAsset(name) || legacy.has(name))
  ) {
    throw occupied;
  }

  await verifyAssets(directory, ["app.mjs", ...assets], manifest.hashes, occupied);
  return true;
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
  await publishAssets(
    {
      destination,
      lock: destination + ".go-mapper-lock",
      marker,
      format: bundleFormat,
      hasPrevious: hasPreviousBundle,
    },
    outputs,
  );
}
