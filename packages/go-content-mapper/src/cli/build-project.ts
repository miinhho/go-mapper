import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeRevision, type AnalyzedRevision } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWorker } from "../compiler/worker-build.js";
import { executable } from "../compiler/workspace.js";
import { linkImports } from "./imports.js";
import { projectFiles } from "./project.js";
import { digest, previousBuild, publishProject, readOutput, type Change } from "./project-output.js";

async function compile(bindings: Map<string, string>, root: string) {
  const assets = new Map<string, Buffer>();
  const packages = new Map<string, { revision: AnalyzedRevision; binary: string }>();
  for (const [name, path] of bindings) {
    const revision = analyzeRevision(resolve(root, path));
    const { module } = revision;
    if (!module.names.length) {
      assets.set(name, Buffer.from(moduleSource(module)));
      continue;
    }
    const key = dirname(revision.file);
    let worker = packages.get(key);
    if (!worker) {
      const artifact = await buildWorker(revision, { trimpath: true });
      try {
        const data = await readFile(artifact.binary);
        const binary = "worker-" + digest(data) + executable;
        assets.set(binary, data);
        worker = { revision, binary };
        packages.set(key, worker);
      } finally {
        await artifact.remove();
      }
    }
    if (worker.revision.stamp !== revision.stamp)
      throw new Error("Go sources changed between imports in " + key);
    const metadata = {
      schema: module.schema,
      signatures: module.signatures.map(({ name, params, result }) => ({ name, params, result })),
    };
    const source = moduleSource(module, {
      imports: 'import { bindPrebuilt } from "go-content-mapper/runtime";',
      expression: `bindPrebuilt(new globalThis.URL("./${worker.binary}", import.meta.url), ${JSON.stringify(metadata)})`,
    });
    assets.set(name, Buffer.from(source));
  }
  return assets;
}

export async function buildProject(project?: string) {
  const { root, out, files, sourceMap } = projectFiles(project);
  const directory = join(out, ".go");
  const previous = await previousBuild(directory);
  const bindings = new Map<string, string>();
  const changes: Change[] = [];
  for (const { source, output } of files) {
    const original = await readOutput(out, output);
    if (!original.includes(".go") && !original.includes("\\u")) continue;
    if (
      /\brequire\(["'][.]{1,2}\/[^"'\n]+\.go["']\)/.test(original) &&
      (output.endsWith(".cjs") || original.includes("Object.defineProperty(exports,"))
    )
      throw new Error("Go imports require Node ESM output: " + output);
    const linked = await linkImports(original, (specifier) => {
      if (!/^\.\.?\//.test(specifier)) return;
      let path: string;
      if (specifier.endsWith(".go")) {
        path = relative(root, fileURLToPath(new URL(specifier, pathToFileURL(source))))
          .split(sep)
          .join("/");
      } else {
        // Incremental tsc can leave already-linked JS untouched.
        const name = relative(directory, resolve(dirname(output), specifier));
        if (!/^[a-f0-9]{64}\.mjs$/.test(name)) return;
        const entry = previous?.bindings[name];
        if (!entry?.endsWith(".go") || digest(entry) + ".mjs" !== name)
          throw new Error("Missing Go binding metadata. Re-emit " + source);
        path = entry;
      }
      const name = digest(path) + ".mjs";
      bindings.set(name, path);
      const dest = relative(dirname(output), join(directory, name)).split(sep).join("/");
      return dest.startsWith("../") ? dest : "./" + dest;
    });
    if (!linked) continue;
    changes.push({ path: output, original, content: linked.code });
    if (sourceMap) {
      const path = output + ".map";
      const json = await readOutput(out, path);
      changes.push({ path, original: json, content: linked.updateMap(json) });
    }
  }
  if (!bindings.size && !previous) return;
  const assets = await compile(bindings, root);
  await publishProject(out, assets, bindings, changes);
}
