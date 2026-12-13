import { chmod, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Metafile, Plugin, PluginBuild } from "esbuild";
import { WorkerBuild, prebuiltSource } from "../build/workers.js";
import { projectSettings } from "../build/settings.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWatchInputs } from "../compiler/sources.js";
import { executable } from "../compiler/workspace.js";
import { libraryName, nativeDirectory } from "../platform/platform.js";
import { digest } from "../prebuilt.js";

const runtimeDirectory = fileURLToPath(new URL("../runtime/", import.meta.url));
const workerNamespace = "go-mapper-worker";

function workerAssets({ outputs }: Metafile) {
  const executables = new Set<string>();

  for (const output of Object.values(outputs)) {
    for (const dependency of output.imports) {
      if (dependency.kind !== "file-loader") {
        continue;
      }

      const inputs = outputs[dependency.path]?.inputs ?? {};
      if (Object.keys(inputs).some((input) => input.startsWith(workerNamespace + ":"))) {
        executables.add(dependency.path);
      }
    }
  }

  return executables;
}

async function installNative(path: string, contents: Uint8Array) {
  try {
    await writeFile(path, contents, { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error;
    }
    if (!(await readFile(path)).equals(contents)) {
      throw new Error("Native asset already exists with different contents: " + path);
    }
  }
}

function configureExecutableAssets(plugin: PluginBuild) {
  const workingDirectory = plugin.initialOptions.absWorkingDir ?? process.cwd();
  plugin.initialOptions.metafile = true;
  plugin.onEnd(async (result) => {
    if (result.errors.length || !result.metafile) {
      return;
    }

    const workers = [...workerAssets(result.metafile)];
    if (!workers.length) {
      return;
    }
    if (!result.outputFiles && process.platform !== "win32") {
      await Promise.all(workers.map((file) => chmod(resolve(workingDirectory, file), 0o755)));
    }

    // esbuild applies assetNames to every file-loader asset. The dynamic linker
    // needs these two exact names in each directory containing a worker.
    const directories = new Set(workers.map(posix.dirname));
    const source = nativeDirectory();
    for (const name of ["mapper.node", libraryName]) {
      const contents = await readFile(join(source, name));
      for (const directory of directories) {
        const output = posix.join(directory, name);
        const path = resolve(workingDirectory, output);
        if (Object.hasOwn(result.metafile.outputs, output)) {
          throw new Error("Native asset conflicts with an esbuild output: " + output);
        }
        if (result.outputFiles) {
          result.outputFiles.push({
            path,
            contents,
            hash: digest(contents),
            get text() {
              return new TextDecoder().decode(this.contents);
            },
          });
        } else {
          await installNative(path, contents);
        }
        result.metafile.outputs[output] = { bytes: contents.length, imports: [], exports: [], inputs: {} };
      }
    }
  });
}

// The file loader needs the final executable before esbuild hashes assets.
// Reuse the active resolvers for aliases and externals without replaying setup or load hooks.
async function plan(plugin: PluginBuild) {
  const options = plugin.initialOptions;
  const cwd = options.absWorkingDir ?? process.cwd();
  const settings = projectSettings(options.tsconfig ? dirname(resolve(cwd, options.tsconfig)) : cwd);
  const paths = new Set<string>();
  await plugin.esbuild.build({
    ...options,
    write: false,
    logLevel: "silent",
    metafile: false,
    plugins: [
      {
        name: "go-imports",
        setup(scan) {
          if ((options.plugins?.length ?? 0) > 1) {
            const suffixes = Object.keys(options.loader ?? {});
            scan.onLoad({ filter: /.*/, namespace: "go-scan-asset" }, () => ({
              contents: "",
              loader: "empty",
            }));
            scan.onLoad({ filter: /.*/, namespace: "file" }, ({ path }) => {
              // Let esbuild select the loader, including compound suffixes.
              // Other plugins may own opaque assets, even as entry points.
              if (
                !extname(path) ||
                /\.(?:[cm]?[jt]sx?|go)$/.test(path) ||
                suffixes.some((suffix) => path.endsWith(suffix))
              ) {
                return;
              }
              return { contents: "", loader: "empty" };
            });
            scan.onResolve(
              { filter: /.*/ },
              async ({ path, kind, importer, namespace, resolveDir, with: attributes }) => {
                const resolved = await plugin.resolve(path, {
                  kind,
                  importer,
                  namespace,
                  resolveDir,
                  with: attributes,
                });
                if (resolved.errors.length) {
                  return { errors: resolved.errors };
                }
                if (resolved.external || resolved.namespace !== "file") {
                  return kind === "entry-point"
                    ? { path: resolved.path, namespace: "go-scan-asset" }
                    : { path: resolved.path, external: true };
                }
                return { path: resolved.path, suffix: resolved.suffix };
              },
            );
          }
          scan.onLoad({ filter: /\.go$/, namespace: "file" }, ({ path }) => {
            paths.add(path);
            return { contents: "", loader: "empty" };
          });
        },
      },
    ],
  });
  return new WorkerBuild(settings, paths);
}

function loadGo(path: string, workers: WorkerBuild) {
  const { revision, id, offset } = workers.binding(path);
  const { module } = revision;
  const watched = buildWatchInputs(revision.file, module.dependencies);
  if (workers.settings.manifest) {
    watched.watchFiles.push(workers.settings.manifest);
  }
  if (revision.file !== path) {
    watched.watchFiles.push(path);
  }

  if (!module.names.length) {
    return { contents: moduleSource(module), ...watched };
  }

  const specifier = JSON.stringify(workerNamespace + ":" + id + "/worker" + executable);
  const contents = prebuiltSource(
    revision,
    `import { bindBundled as bindPrebuilt } from "./prebuilt.js";\nimport binary from ${specifier};`,
    "binary",
    offset,
    workers.settings.timeout,
  );

  return { contents, resolveDir: runtimeDirectory, ...watched };
}

/** Bundle Go calls and emit the associated native executables as esbuild file assets. */
export function goModulePlugin(): Plugin {
  return {
    name: "go-content-mapper",
    setup(plugin) {
      configureExecutableAssets(plugin);

      let pending: Promise<WorkerBuild> | undefined;
      const workers = () => (pending ??= plan(plugin));
      plugin.onStart(() => {
        pending = undefined;
      });

      plugin.onLoad({ filter: /\.go$/, namespace: "file" }, async ({ path }) =>
        loadGo(path, await workers()),
      );

      plugin.onResolve({ filter: /^go-mapper-worker:/ }, ({ path }) => ({
        path: path.slice(workerNamespace.length + 1),
        namespace: workerNamespace,
      }));

      plugin.onLoad({ filter: /.*/, namespace: workerNamespace }, async ({ path }) => {
        const [id] = path.split("/");
        return { contents: await (await workers()).compile(id), loader: "file" };
      });
    },
  };
}
