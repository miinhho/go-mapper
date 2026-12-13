import { chmod } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Metafile, Plugin } from "esbuild";
import { WorkerBuild, prebuiltSource } from "../build/workers.js";
import { analyzeRevision } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWatchInputs } from "../compiler/sources.js";
import { executable } from "../compiler/workspace.js";

const runtimeDirectory = fileURLToPath(new URL("../runtime/", import.meta.url));
const workerNamespace = "go-mapper-worker";

async function makeWorkersExecutable({ outputs }: Metafile, workingDirectory: string) {
  const executables = new Set<string>();

  for (const output of Object.values(outputs)) {
    for (const dependency of output.imports) {
      if (dependency.kind !== "file-loader") {
        continue;
      }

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
          if (!result.errors.length && result.metafile) {
            await makeWorkersExecutable(result.metafile, workingDirectory);
          }
        });
      }

      let workers = new WorkerBuild();
      plugin.onStart(() => {
        workers = new WorkerBuild();
      });
      plugin.onResolve({ filter: /^go-mapper-worker:/ }, ({ path }) => ({
        path: path.slice(workerNamespace.length + 1),
        namespace: workerNamespace,
      }));
      plugin.onLoad({ filter: /.*/, namespace: workerNamespace }, async ({ path }) => {
        return { contents: await workers.compile(path.split("/")[0]), loader: "file" };
      });
      plugin.onLoad({ filter: /\.go$/, namespace: "file" }, ({ path }) => {
        const revision = analyzeRevision(path);
        const { module } = revision;
        const { watchDirs, watchFiles } = buildWatchInputs(path, module.dependencies);
        if (module.names.length === 0) {
          return { contents: moduleSource(module), watchDirs, watchFiles };
        }

        const id = workers.register(revision);
        const specifier = JSON.stringify(workerNamespace + ":" + id + "/worker" + executable);
        return {
          contents: prebuiltSource(
            revision,
            `import { bindPrebuilt } from "./prebuilt.js";\nimport binary from ${specifier};`,
            "binary",
          ),
          watchDirs,
          watchFiles,
          resolveDir: runtimeDirectory,
        };
      });
    },
  };
}
