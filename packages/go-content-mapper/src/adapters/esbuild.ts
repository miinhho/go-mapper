import { createHash } from "node:crypto";
import { chmod, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Metafile, Plugin } from "esbuild";
import type { AnalyzedModule, WorkerModule } from "../contract.js";
import { analyze } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWatchInputs } from "../compiler/sources.js";
import { buildWorker } from "../compiler/worker-build.js";
import { executable } from "../compiler/workspace.js";

const runtimeDirectory = fileURLToPath(new URL("../runtime/", import.meta.url));
const workerNamespace = "go-mapper-worker";

async function compileWorker(module: AnalyzedModule) {
  const artifact = await buildWorker(module.worker, { trimpath: true });
  try {
    return await readFile(artifact.binary);
  } finally {
    await artifact.remove();
  }
}

async function makeWorkersExecutable({ outputs }: Metafile, workingDirectory: string) {
  const executables = new Set<string>();
  for (const output of Object.values(outputs)) {
    for (const dependency of output.imports) {
      if (dependency.kind !== "file-loader") continue;
      const inputs = outputs[dependency.path]?.inputs ?? {};
      if (Object.keys(inputs).some((input) => input.startsWith(workerNamespace + ":"))) {
        executables.add(resolve(workingDirectory, dependency.path));
      }
    }
  }
  await Promise.all([...executables].map((file) => chmod(file, 0o755)));
}

/** Bundle Go calls and emit the associated native executables as esbuild file assets. */
export function goModulePlugin(): Plugin {
  return {
    name: "go-content-mapper",
    setup(plugin) {
      if (plugin.initialOptions.write !== false && process.platform !== "win32") {
        const workingDirectory = plugin.initialOptions.absWorkingDir ?? process.cwd();
        plugin.initialOptions.metafile = true;
        plugin.onEnd(async (result) => {
          if (!result.errors.length && result.metafile)
            await makeWorkersExecutable(result.metafile, workingDirectory);
        });
      }

      const workers = new Map<string, AnalyzedModule>();
      plugin.onStart(() => workers.clear());
      plugin.onResolve({ filter: /^go-mapper-worker:/ }, ({ path }) => ({
        path: path.slice(workerNamespace.length + 1),
        namespace: workerNamespace,
      }));
      plugin.onLoad({ filter: /.*/, namespace: workerNamespace }, async ({ path }) => {
        const module = workers.get(path);
        if (!module) throw new Error("Missing Go worker asset " + path);
        return { contents: await compileWorker(module), loader: "file" };
      });
      plugin.onLoad({ filter: /\.go$/, namespace: "file" }, ({ path }) => {
        const module = analyze(path, { runtime: true });
        const { watchDirs, watchFiles } = buildWatchInputs(path, module.dependencies);
        if (module.names.length === 0) {
          return { contents: moduleSource(module), watchDirs, watchFiles };
        }

        const key = JSON.stringify([dirname(path), module.package]);
        const hash = createHash("sha256").update(key).digest("hex");
        const id = `${hash}/worker${executable}`;
        workers.set(id, module);
        const metadata: WorkerModule = {
          schema: module.schema,
          signatures: module.signatures.map(({ name, params, result }) => ({ name, params, result })),
        };
        const specifier = JSON.stringify(workerNamespace + ":" + id);
        return {
          contents: moduleSource(module, {
            imports: `import { bindPrebuilt } from "./prebuilt.js";\nimport binary from ${specifier};`,
            expression: `bindPrebuilt(new globalThis.URL(binary, import.meta.url), ${JSON.stringify(metadata)})`,
          }),
          watchDirs,
          watchFiles,
          resolveDir: runtimeDirectory,
        };
      });
    },
  };
}
