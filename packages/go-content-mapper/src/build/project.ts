import { resolve } from "node:path";
import { API } from "typescript/sync";
import { projectSettings } from "./settings.js";
import { moduleSource } from "../compiler/module-source.js";
import { executable } from "../compiler/workspace.js";
import { WorkerBuild, prebuiltSource } from "./workers.js";
import { discover } from "./imports.js";
import { projectInputs, type BuildOptions } from "./inputs.js";
import { registrationSource } from "./registration.js";
import { digest, registrationName } from "../prebuilt.js";
import { publishProject } from "./output.js";

async function compile(bindings: Map<string, string>, root: string) {
  const assets = new Map<string, Buffer>();
  const workers = new WorkerBuild(
    projectSettings(root),
    Array.from(bindings.values(), (path) => resolve(root, path)),
  );
  const binaries = new Map<string, string>();

  async function binaryFor(id: string) {
    const existing = binaries.get(id);
    if (existing) {
      return existing;
    }

    const data = await workers.compile(id);
    const binary = "worker-" + digest(data) + executable;
    assets.set(binary, data);
    binaries.set(id, binary);
    return binary;
  }

  for (const [name, path] of bindings) {
    const { revision, id, offset } = workers.binding(resolve(root, path));
    const { module } = revision;
    if (!module.names.length) {
      assets.set(name, Buffer.from(moduleSource(module)));
      continue;
    }

    const binary = await binaryFor(id);
    const source = prebuiltSource(
      revision,
      'import { bindPrebuilt } from "go-content-mapper/runtime";',
      JSON.stringify("./" + binary),
      offset,
      workers.settings.timeout,
    );
    assets.set(name, Buffer.from(source));
  }

  return assets;
}

async function scanProject(options: BuildOptions) {
  using api = new API();
  const inputs = projectInputs(api, options);
  return { project: inputs.project, out: inputs.out, ...(await discover(api, inputs)) };
}

export async function buildProject(options: BuildOptions) {
  const { imports, bindings, project, out } = await scanProject(options);
  const assets = await compile(bindings, project);
  if (imports.length) {
    assets.set(registrationName, Buffer.from(registrationSource(imports)));
  }

  await publishProject(out, assets);
}
