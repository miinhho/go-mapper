import { chmod, readFile } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { moduleSource } from "../../binding/module-source.js";
import { analyzeRevision, type AnalyzedRevision } from "../../compiler/analyze.js";
import { executable } from "../../compiler/workspace.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import { prebuiltSource, WorkerBuild } from "../../worker-build/index.js";

const runtime = "virtual:go-content-mapper/runtime";
const addon = "go/mapper.node";

export function production(): Plugin {
  const modules = new Map<string, AnalyzedRevision>();
  const workers = new Map<string, { fileName: string; source: Uint8Array }>();
  let native: Promise<Uint8Array> | undefined;
  const links = new Map<string, { fileName: string; offset: number }>();
  let reference: string | undefined;
  let settings: ReturnType<typeof projectSettings>;
  return {
    name: "go-content-mapper:build",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "ssr",
    enforce: "pre",
    buildStart() {
      modules.clear();
      workers.clear();
      reference = undefined;
      native = undefined;
      links.clear();
      settings = projectSettings(this.environment.config.root);
    },
    resolveId(id) {
      if (id === runtime) {
        return fileURLToPath(import.meta.resolve("#go-mapper/bundled")).replaceAll("\\", "/");
      }
    },
    async load(id) {
      if (!id.endsWith(".go")) {
        return;
      }
      const revision = analyzeRevision(id);
      modules.set(id, revision);
      const { module } = revision;
      for (const file of [...module.watchFiles, ...module.watchDirs]) {
        this.addWatchFile(file);
      }
      if (settings.manifest) {
        this.addWatchFile(settings.manifest);
      }
      if (!module.names.length) {
        return moduleSource(module);
      }
      // Rolldown retains the originating module ID for a file reference until
      // rendering, when we know both the dispatch order and the chunk path.
      native ??= readFile(join(nativeDirectory(), "mapper.node"));
      const source = await native;
      reference ??= this.emitFile({
        type: "asset",
        name: "mapper.node",
        source,
        fileName: this.environment.config.build.emitAssets ? addon : undefined,
      });
      return prebuiltSource(
        revision,
        {
          kind: "deferred",
          runtime,
          expression: "import.meta.ROLLUP_FILE_URL_" + reference,
        },
        settings.worker,
      );
    },
    async buildEnd(error) {
      if (error || !modules.size) {
        return;
      }
      const plan = new WorkerBuild(settings, modules.values());
      for (const [moduleId, { file, module }] of modules) {
        if (!module.names.length) {
          continue;
        }
        const { id, offset } = plan.binding(file);
        let worker = workers.get(id);
        if (!worker) {
          const source = await plan.compile(id);
          worker = { source, fileName: "go/worker-" + digest(source) + executable };
          workers.set(id, worker);
        }
        links.set(moduleId, { fileName: worker.fileName, offset });
      }
    },
    resolveFileUrl({ referenceId, moduleId, chunkId, format }) {
      if (referenceId !== reference) {
        return;
      }
      if (format !== "es") {
        this.error("Go imports require ESM output for Vite Node SSR.");
      }
      const link = links.get(moduleId);
      if (!link) {
        this.error("Missing Go worker binding for " + moduleId);
      }
      const path = posix.relative(posix.dirname(chunkId), link.fileName);
      return `({path:${JSON.stringify(path)},offset:${link.offset}})`;
    },
    generateBundle: {
      order: "post",
      async handler(_, bundle) {
        if (!native) {
          return;
        }
        const assets = [...workers.values()];
        // Vite drops ordinary assets from SSR output before post hooks run.
        if (!this.environment.config.build.emitAssets) {
          assets.push({ fileName: addon, source: await native });
        }
        for (const asset of assets) {
          if (Object.hasOwn(bundle, asset.fileName)) {
            this.error("Go asset conflicts with Vite output: " + asset.fileName);
          }
          this.emitFile({ type: "asset", ...asset });
        }
      },
    },
    async writeBundle({ dir }) {
      if (dir && process.platform !== "win32") {
        for (const { fileName } of workers.values()) {
          await chmod(resolve(dir, fileName), 0o755);
        }
      }
    },
  };
}
