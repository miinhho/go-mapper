import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DevEnvironment, Plugin } from "vite";
import { moduleSource } from "../../binding/module-source.js";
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
          const file = realpathSync(id);
          const key = modules.get(id)?.key ?? randomUUID();
          modules.set(id, { directory: dirname(file), key });
          const { module, call } = await session.prepare(file);
          if (!call) {
            bindings.delete(key);
            return moduleSource(module);
          }
          bindings.set(key, call);
          return moduleSource(module, {
            imports: 'import { createRequire } from "node:module";',
            expression: `createRequire(import.meta.url)(${JSON.stringify(registry)}).lookup("${key}")`,
          });
        },
        async closeBundle() {
          for (const { key } of modules.values()) {
            bindings.delete(key);
          }
          modules.clear();
          await session.close();
        },
      };
    },
  };
}
