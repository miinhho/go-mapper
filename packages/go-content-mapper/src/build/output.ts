import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { manifestName, manifestFormat, registrationName } from "../prebuilt.js";
import { existingFiles, publishAssets, verifyAssets, type Asset } from "../publication/assets.js";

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
  if (result?.format !== manifestFormat || !assets.includes(registrationName)) {
    throw occupied;
  }

  await verifyAssets(directory, assets, result.hashes, occupied);
  return true;
}

export async function publishProject(out: string, assets: ReadonlyMap<string, Asset>) {
  for (const name of assets.keys()) {
    if (!validName(name)) {
      throw new Error("Invalid Go asset " + name);
    }
  }

  if (assets.size && !assets.has(registrationName)) {
    throw new Error("Missing Go registration");
  }

  await publishAssets(
    {
      destination: join(out, ".go"),
      lock: join(out, ".go-mapper-lock"),
      marker: manifestName,
      format: manifestFormat,
      hasPrevious: previousBuild,
    },
    assets,
  );
}
