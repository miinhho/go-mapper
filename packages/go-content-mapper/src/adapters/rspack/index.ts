import type { RspackPluginInstance } from "@rspack/core";
import { randomUUID } from "node:crypto";
import { chmod, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleRevision } from "../../compiler/analyze.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import { WorkerBuild } from "../../worker-build/index.js";
import type { WorkerManifest } from "../manifest.js";
import { closeSession } from "./development.js";
import type { Options } from "./loader.js";

export { closeWorkers } from "./development.js";

const name = "go-content-mapper";
const manifest = "go/manifest.json";

interface PluginOptions {
  /** Path from the production server's working directory to the Rspack output. */
  outputDirectory?: string;
}

/** Compile Go imports in a Node.js server bundle. */
export function goModulePlugin({ outputDirectory }: PluginOptions = {}): RspackPluginInstance {
  return {
    apply(compiler) {
      const { target, mode, module } = compiler.options;
      if (![target].flat().some((item) => item && /^node[\d.]*$/.test(item))) {
        return;
      }
      const session = mode === "development" ? randomUUID() : undefined;
      const options: Options = {
        session,
        manifest: outputDirectory === undefined ? undefined : posix.join(outputDirectory, manifest),
      };
      const loader = fileURLToPath(new URL("./loader.js", import.meta.url));
      module.rules.push({ test: /\.go$/, type: "javascript/auto", use: [{ loader, options }] });
      if (session) {
        compiler.hooks.shutdown.tapPromise(name, () => closeSession(session));
        return;
      }

      // Bundled workers supply their own addon. Do not resolve the installed package fallback.
      const platform = fileURLToPath(new URL("../../platform/platform.js", import.meta.url));
      module.rules.push({ test: (path) => path === platform, parser: { url: false } });
      const executables = new Set<string>();
      compiler.hooks.thisCompilation.tap(name, (compilation) => {
        executables.clear();
        const imports = new Map<string, BundleRevision>();
        // Read every module, including cached loaders, before module concatenation.
        compilation.hooks.finishModules.tap(name, (modules) => {
          for (const item of modules) {
            const entry = item.buildInfo?.goMapper;
            if (entry) {
              imports.set(entry.key, entry.revision);
            }
          }
        });
        compilation.hooks.processAssets.tapPromise(name, async () => {
          if (!imports.size || compilation.errors.length) {
            return;
          }
          const plan = new WorkerBuild(projectSettings(compiler.context), imports.values());
          const bindings: WorkerManifest = {};
          function emit(file: string, bytes: Buffer | string) {
            if (compilation.getAsset(file)) {
              throw new Error("Go asset conflicts with server output: " + file);
            }
            compilation.emitAsset(file, new compiler.rspack.sources.RawSource(bytes));
          }
          for (const [key, revision] of imports) {
            const { id, offset } = plan.binding(revision.file);
            const { fileName, contents } = await plan.artifact(id);
            const path = "go/" + fileName;
            if (!executables.has(path)) {
              emit(path, Buffer.from(contents.buffer, contents.byteOffset, contents.byteLength));
              executables.add(path);
            }
            bindings[key] = { file: fileName, offset };
          }
          emit("go/mapper.node", await readFile(join(nativeDirectory(), "mapper.node")));
          emit(manifest, JSON.stringify(bindings));
        });
      });
      compiler.hooks.afterEmit.tapPromise(name, async () => {
        if (process.platform !== "win32") {
          for (const path of executables) {
            await chmod(join(compiler.outputPath, path), 0o755);
          }
        }
      });
    },
  };
}
