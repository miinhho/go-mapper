import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DevEnvironment, Plugin } from "vite";
import { moduleSource } from "../../binding/module-source.js";
import { analyzeRevision } from "../../compiler/analyze.js";
import { createDevelopmentSession } from "../../development/session.js";
import { projectSettings } from "../../project/settings.js";

// A plugin host can evaluate ESM in its own graph. Share Node's registry with SSR.
const require = createRequire(import.meta.url);
const registry = require.resolve("./registry.js");
const { bindings }: typeof import("./registry.js") = require(registry);

export function development(): Plugin {
  return {
    name: "go-content-mapper:dev",
    apply: "serve",
    enforce: "pre",
    applyToEnvironment(environment) {
      if (environment.name !== "ssr") {
        return false;
      }
      let graph: DevEnvironment["moduleGraph"];
      const modules = new Map<string, { directory: string; key: string }>();
      const failed = new Map<string, FSWatcher>();
      function invalidateModule(id: string) {
        const node = graph.getModuleById(id);
        if (node) {
          graph.invalidateModule(node);
        }
      }
      const session = createDevelopmentSession({
        defaults: () => projectSettings(environment.config.root).worker,
        invalidate(directory) {
          for (const [id, entry] of modules) {
            if (entry.directory === directory) {
              invalidateModule(id);
            }
          }
        },
      });
      return {
        name: "go-content-mapper:ssr",
        enforce: "pre",
        async load(id) {
          if (!id.endsWith(".go") || this.environment.mode !== "dev") {
            return;
          }
          graph = this.environment.moduleGraph;
          let revision, call;
          try {
            revision = analyzeRevision(id);
            call = await session.prepare(revision);
            failed.get(id)?.close();
            failed.delete(id);
          } catch (error) {
            // Failed analysis leaves no revision subscription. Vite can coalesce
            // consecutive saves, so watch siblings until analysis succeeds again.
            if (!failed.has(id)) {
              const watcher = watch(dirname(id), { persistent: false }, (_, file) => {
                if (!file || file.endsWith(".go")) {
                  invalidateModule(id);
                }
              });
              failed.set(id, watcher);
              watcher.on("error", () => {
                failed.delete(id);
                invalidateModule(id);
              });
            }
            throw error;
          }
          const key = modules.get(id)?.key ?? randomUUID();
          modules.set(id, { directory: dirname(revision.file), key });
          if (!call) {
            bindings.delete(key);
            return moduleSource(revision.module);
          }
          bindings.set(key, call);
          return moduleSource(revision.module, {
            imports: 'import { createRequire } from "node:module";',
            expression: `createRequire(import.meta.url)(${JSON.stringify(registry)}).lookup("${key}")`,
          });
        },
        async closeBundle() {
          for (const { key } of modules.values()) {
            bindings.delete(key);
          }
          for (const watcher of failed.values()) {
            watcher.close();
          }
          failed.clear();
          modules.clear();
          await session.close();
        },
      };
    },
  };
}
