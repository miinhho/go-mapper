import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { DevEnvironment, Plugin } from "vite";
import { moduleSource } from "../../binding/module-source.js";
import { analyzeRevision } from "../../compiler/analyze.js";
import { createDevelopmentSession } from "../../development/session.js";
import { projectSettings } from "../../project/settings.js";
import { bindings } from "./registry.js";

const registry = fileURLToPath(new URL("./registry.js", import.meta.url));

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
      const failed = new Set<string>();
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
        // Failed imports have no analyzer subscription. A sibling edit must
        // still evict Vite's cached SSR error before the next request.
        perEnvironmentWatchChangeDuringDev: true,
        watchChange(file) {
          if (file.endsWith(".go")) {
            for (const id of failed) {
              if (dirname(file) === dirname(id)) {
                invalidateModule(id);
              }
            }
          }
        },
        async load(id) {
          if (!id.endsWith(".go") || this.environment.mode !== "dev") {
            return;
          }
          graph = this.environment.moduleGraph;
          let revision, call;
          try {
            revision = analyzeRevision(id);
            call = await session.prepare(revision);
            failed.delete(id);
          } catch (error) {
            failed.add(id);
            this.addWatchFile(dirname(id));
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
          failed.clear();
          modules.clear();
          await session.close();
        },
      };
    },
  };
}
