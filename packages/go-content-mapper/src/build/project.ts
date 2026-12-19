import { resolve } from "node:path";
import { projectSettings } from "../project/settings.js";
import { WorkerBuild, type LinkWorker } from "../worker-build/index.js";
import { discover } from "./imports.js";
import { projectInputs, type BuildOptions } from "./inputs.js";
import { registrationSource } from "./registration.js";
import { registrationName } from "../prebuilt.js";
import type { Asset } from "../publication/assets.js";
import { publishProject } from "./output.js";

async function compile(bindings: Map<string, string>, root: string) {
  const assets = new Map<string, Asset>();
  const workers = new WorkerBuild(
    projectSettings(root),
    Array.from(bindings.values(), (path) => resolve(root, path)),
  );
  const link: LinkWorker = async ({ id }) => {
    const { fileName, contents } = await workers.artifact(id);
    assets.set(fileName, { contents, executable: true });
    return { kind: "relative", path: "./" + fileName };
  };

  for (const [name, path] of bindings) {
    const { contents } = await workers.module(resolve(root, path), link);
    assets.set(name, { contents: Buffer.from(contents), executable: false });
  }

  return assets;
}

export async function buildProject(options: BuildOptions) {
  const inputs = projectInputs(options);
  const { imports, bindings } = await discover(inputs);
  const assets = await compile(bindings, inputs.project);
  if (imports.length) {
    assets.set(registrationName, { contents: Buffer.from(registrationSource(imports)), executable: false });
  }

  await publishProject(inputs.out, assets);
}
