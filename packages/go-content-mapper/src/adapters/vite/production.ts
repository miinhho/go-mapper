import { chmod, readFile } from "node:fs/promises";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { moduleSource } from "../../binding/module-source.js";
import { analyzeBundle, type BundleRevision } from "../../compiler/analyze.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import { prebuiltSource, WorkerBuild } from "../../worker-build/index.js";

const runtime = "virtual:go-content-mapper/runtime";
const addon = "go/mapper.node";

export function production(nitroRoot?: string): Plugin {
  const modules = new Map<string, BundleRevision>();
  const workers = new Map<string, { fileName: string; source: Uint8Array }>();
  let native: Promise<Uint8Array> | undefined;
  const links = new Map<string, { fileName: string; offset: number }>();
  let reference: string | undefined;
  let settings: ReturnType<typeof projectSettings>;
  let emitAssets: boolean;
  const plugin = {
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
      settings = projectSettings(nitroRoot ?? this.environment.config.root);
      emitAssets = nitroRoot !== undefined || this.environment.config.build.emitAssets;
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
      const revision = analyzeBundle(id);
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
      // Rollup and Rolldown retain the originating module ID for a file reference until
      // rendering, when we know both the dispatch order and the chunk path.
      native ??= readFile(join(nativeDirectory(), "mapper.node"));
      const source = await native;
      reference ??= this.emitFile({
        type: "asset",
        name: "mapper.node",
        source,
        fileName: emitAssets ? addon : undefined,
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
          const { contents, fileName } = await plan.artifact(id);
          worker = { source: contents, fileName: "go/" + fileName };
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
      // Nitro resolves import.meta.url against its server entry, even in lazy chunks.
      const path = nitroRoot ? link.fileName : posix.relative(posix.dirname(chunkId), link.fileName);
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
        if (!emitAssets) {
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
  } satisfies Plugin;
  if (!nitroRoot) {
    return plugin;
  }
  // Nitro replaces import.meta during transform. Introduce Rollup's file
  // references afterwards so resolveFileUrl can still link each Go import.
  return {
    ...plugin,
    load(id) {
      if (id.endsWith(".go")) {
        return "";
      }
    },
    transform: {
      order: "post",
      handler(_, id) {
        return plugin.load.call(this, id);
      },
    },
  };
}
