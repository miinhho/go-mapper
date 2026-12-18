import { join } from "node:path";
import { isWorkerFile } from "../worker-build/filename.js";
import { manifestName, manifestFormat, registrationName } from "../prebuilt.js";
import { type OutputFormat, publishAssets, type Asset } from "../publication/assets.js";

function validName(name: string) {
  return name === registrationName || /^[a-f0-9]{64}\.mjs$/.test(name) || isWorkerFile(name);
}

const output: OutputFormat = {
  marker: manifestName,
  format: manifestFormat,
  occupied: (directory) => "Refusing to replace unmanaged Go output in " + directory,
  valid: (names) => names.includes(registrationName) && names.every(validName),
};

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
      ...output,
    },
    assets,
  );
}
