import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { openOutput, readAsset, type Asset } from "../../publication/assets.js";
import { isWorkerFile } from "../../worker-build/filename.js";
import { assetDirectory, goOutput, removePublicMarkers } from "./assets.js";
import type { WorkerManifest } from "./runtime.js";
import type { BuildOutput } from "./session.js";
import { stageStandalone, standalonePaths } from "./standalone.js";

export async function cleanMarkers(output: BuildOutput, prefix: string) {
  await removePublicMarkers(output.distDir, prefix);
  if (output.standaloneRoot) {
    await removePublicMarkers(standalonePaths(output, output.standaloneRoot).dist, prefix);
  }
}

// Hooks can modify the output after compilation. Only deploy the bytes we verified.
async function verifyWorkers(directory: string, manifest: string, standalone: boolean) {
  const hashes = await openOutput(directory, goOutput);
  const hash = hashes?.get(manifest);
  if (!hashes || !hash) {
    throw new Error("Missing Go worker manifest " + manifest);
  }
  const contents = await readAsset(directory, goOutput, manifest, hash);
  const bindings: WorkerManifest = JSON.parse(contents.toString("utf8"));
  const workers = new Set(Object.values(bindings).map(({ file }) => file));
  const binaries = [...hashes.keys()].filter(isWorkerFile);
  if (workers.size !== binaries.length || !binaries.every((name) => workers.has(name))) {
    throw new Error("Invalid Go worker list in " + manifest);
  }

  const assets = new Map<string, Asset>();
  assets.set(manifest, { contents, executable: false });
  for (const [name, digest] of hashes) {
    if (name === manifest) {
      continue;
    }
    const bytes = await readAsset(directory, goOutput, name, digest);
    const executable = workers.has(name);
    if (standalone) {
      assets.set(name, { contents: bytes, executable });
    } else if (executable && process.platform !== "win32") {
      await access(join(directory, name), constants.X_OK);
    }
  }
  return assets;
}

export async function finishBuild(output: BuildOutput) {
  const { projectDir, manifest, standaloneRoot } = output;
  const assets = manifest
    ? await verifyWorkers(join(projectDir, assetDirectory), manifest, !!standaloneRoot)
    : new Map<string, Asset>();
  if (standaloneRoot) {
    await stageStandalone(output, standaloneRoot, assets);
  }
}
