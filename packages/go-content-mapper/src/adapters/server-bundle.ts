import { chmod, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { moduleSource } from "../binding/module-source.js";
import { analyzeBundle, type BundleRevision, type WatchPaths } from "../compiler/analyze.js";
import { nativeDirectory } from "../platform/platform.js";
import { projectSettings } from "../project/settings.js";
import { prebuiltSource, WorkerBuild } from "../worker-build/index.js";

const runtime = "virtual:go-content-mapper/runtime";
const addon = "go/mapper.node";

export interface WatchContext {
  addWatchFile(file: string): void;
}

export function analyzeWatchedBundle(context: WatchContext, id: string) {
  const watch = ({ watchFiles, watchDirs }: WatchPaths) => {
    for (const path of [...watchFiles, ...watchDirs]) {
      context.addWatchFile(path);
    }
  };
  const revision = analyzeBundle(id, watch);
  watch(revision.module);
  return revision;
}

interface Assets {
  emitFile(asset: { type: "asset"; name?: string; fileName?: string; source: Uint8Array }): string;
}

interface FileReference {
  referenceId: string;
  moduleId: string;
  chunkId: string;
  format: string;
}

export function serverBundle(workerPath: (chunk: string, file: string) => string) {
  const modules = new Map<string, BundleRevision>();
  const workers = new Map<string, { fileName: string; source: Uint8Array }>();
  let native: Promise<Uint8Array> | undefined;
  const links = new Map<string, { fileName: string; offset: number }>();
  let reference: string | undefined;
  let settings: ReturnType<typeof projectSettings>;
  let emitAssets: boolean;
  function start(root: string, emit: boolean) {
    modules.clear();
    workers.clear();
    reference = undefined;
    native = undefined;
    links.clear();
    settings = projectSettings(root);
    emitAssets = emit;
  }

  async function load(context: Assets & WatchContext, id: string, revision: BundleRevision) {
    modules.set(id, revision);
    const { module } = revision;
    if (settings.manifest) {
      context.addWatchFile(settings.manifest);
    }
    if (!module.names.length) {
      return moduleSource(module);
    }
    // Rollup and Rolldown retain the originating module ID for a file reference until
    // rendering, when we know both the dispatch order and the chunk path.
    native ??= readFile(join(nativeDirectory(), "mapper.node"));
    const source = await native;
    reference ??= context.emitFile({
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
  }

  const hooks = {
    resolveId(id: string) {
      if (id === runtime) {
        return fileURLToPath(import.meta.resolve("#go-mapper/bundled")).replaceAll("\\", "/");
      }
    },
    async buildEnd(error?: unknown) {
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
    resolveFileUrl({ referenceId, moduleId, chunkId, format }: FileReference) {
      if (referenceId !== reference) {
        return;
      }
      if (format !== "es") {
        throw new Error("Go imports require ESM server output.");
      }
      const link = links.get(moduleId);
      if (!link) {
        throw new Error("Missing Go worker binding for " + moduleId);
      }
      const path = workerPath(chunkId, link.fileName);
      return `({path:${JSON.stringify(path)},offset:${link.offset}})`;
    },
    generateBundle: {
      order: "post" as const,
      async handler(this: Assets, _: unknown, bundle: object) {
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
            throw new Error("Go asset conflicts with server output: " + asset.fileName);
          }
          this.emitFile({ type: "asset", ...asset });
        }
      },
    },
    async writeBundle({ dir }: { dir?: string }) {
      if (dir && process.platform !== "win32") {
        for (const { fileName } of workers.values()) {
          await chmod(resolve(dir, fileName), 0o755);
        }
      }
    },
  };
  return { start, load, hooks };
}
