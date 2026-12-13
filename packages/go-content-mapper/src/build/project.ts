import { resolve } from "node:path";
import { WorkerBuild, prebuiltSource } from "./workers.js";
import { analyzeRevision } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { executable } from "../compiler/workspace.js";
import { discover } from "./imports.js";
import { projectInputs, type BuildOptions } from "./inputs.js";
import { registrationSource } from "./registration.js";
import { digest, publishProject } from "./output.js";

async function compile(bindings: Map<string, string>, root: string) {
  const assets = new Map<string, Buffer>();
  const workers = new WorkerBuild();
  const binaries = new Map<string, string>();

  for (const [name, path] of bindings) {
    const revision = analyzeRevision(resolve(root, path));
    const { module } = revision;
    if (!module.names.length) {
      assets.set(name, Buffer.from(moduleSource(module)));
      continue;
    }

    const id = workers.register(revision);
    let binary = binaries.get(id);
    if (!binary) {
      const data = await workers.compile(id);
      binary = "worker-" + digest(data) + executable;
      assets.set(binary, data);
      binaries.set(id, binary);
    }

    const source = prebuiltSource(
      revision,
      'import { bindPrebuilt } from "go-content-mapper/runtime";',
      JSON.stringify("./" + binary),
    );
    assets.set(name, Buffer.from(source));
  }

  return assets;
}

export async function buildProject(options: BuildOptions) {
  const inputs = projectInputs(options);
  const { imports, bindings } = await discover(inputs);
  const assets = await compile(bindings, inputs.project);
  if (imports.length) {
    assets.set("register.mjs", Buffer.from(registrationSource(imports)));
  }

  await publishProject(inputs.out, assets);
}
