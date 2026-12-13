import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { manifestName, manifestFormat, registrationName } from "../prebuilt.js";
import { existingFiles, install, RestoreError, stageAssets, verifyAssets } from "./assets.js";

function validName(name: string) {
  return name === registrationName || /^(?:[a-f0-9]{64}\.mjs|worker-[a-f0-9]{64}(?:\.exe)?)$/.test(name);
}

async function previousBuild(directory: string) {
  const occupied = new Error("Refusing to replace unmanaged Go output in " + directory);
  const files = await existingFiles(directory, occupied);
  if (!files) {
    return false;
  }

  const assets = files.filter((name) => name !== manifestName);
  if (!files.includes(manifestName) || !assets.every(validName)) {
    throw occupied;
  }

  const result = JSON.parse(await readFile(join(directory, manifestName), "utf8"));
  if (result?.format === "go-content-mapper/1") {
    throw new Error(
      "Legacy Go build. Clean the output and re-emit JavaScript before running go-mapper build.",
    );
  }
  if (result?.format !== manifestFormat) {
    throw occupied;
  }

  await verifyAssets(directory, assets, result.hashes, occupied);
  return true;
}

// Keep staging and rollback inside the mapper's lock, never touch app files.
export async function publishProject(out: string, assets: Map<string, Buffer>) {
  for (const name of assets.keys()) {
    if (!validName(name)) {
      throw new Error("Invalid Go asset " + name);
    }
  }

  const directory = join(out, ".go");
  const lock = join(out, ".go-mapper-lock");
  const next = join(lock, "next");
  const backup = join(lock, "previous");
  let retained = false;

  await mkdir(lock);
  try {
    const previous = await previousBuild(directory);
    if (!assets.size) {
      if (previous) {
        await rename(directory, backup);
      }
      return;
    }

    await stageAssets(next, assets, manifestName, manifestFormat);
    await install(next, directory, previous ? backup : undefined);
  } catch (error) {
    retained = error instanceof RestoreError;
    throw error;
  } finally {
    if (!retained) {
      await rm(lock, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
