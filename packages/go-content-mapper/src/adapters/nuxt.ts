import { fileURLToPath, pathToFileURL } from "node:url";
import type { Plugin } from "vite";
import { developmentSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";
import { production } from "./vite/production.js";

// Nuxt runs SSR in a separate worker. Bind there instead of looking up
// a function in the Vite dev server's module registry.
const runtime = new URL("./development.js", import.meta.url).href;

function development(): Plugin {
  return {
    name: "go-content-mapper:nuxt-dev",
    resolveId(id) {
      if (id === runtime) {
        return { id, external: true };
      }
    },
    load(id) {
      if (!id.endsWith(".go")) {
        return;
      }
      const { module, file, stamp } = analyzeBundle(id);
      for (const path of [...module.watchFiles, ...module.watchDirs]) {
        this.addWatchFile(path);
      }
      return developmentSource(module, { file }, stamp, runtime);
    },
  };
}

// Vite builds the SSR app first. Leave Go imports for Nitro to link with
// the API routes, preserving the location resolved by Vite.
function serverImports(): Plugin {
  return {
    name: "go-content-mapper:nuxt-ssr",
    async resolveId(id, importer) {
      if (!id.endsWith(".go")) {
        return;
      }
      const resolved = await this.resolve(id, importer, { skipSelf: true });
      if (resolved) {
        return { id: pathToFileURL(resolved.id).href, external: true };
      }
    },
  };
}

interface Nitro {
  options: { node: boolean };
  hooks: {
    hook(name: "rollup:before", setup: (nitro: unknown, config: { plugins: Plugin[] }) => void): void;
  };
}

interface Nuxt {
  options: { rootDir: string; dev: boolean; vite: { plugins?: Plugin[] } };
  hook(name: "nitro:init", setup: (nitro: Nitro) => void): void;
}

export default function goMapper(_: unknown, nuxt: Nuxt) {
  const { rootDir, dev, vite } = nuxt.options;
  vite.plugins ??= [];
  vite.plugins.push({
    name: "go-content-mapper:nuxt",
    enforce: "pre",
    applyToEnvironment(environment) {
      if (environment.name === "ssr") {
        return dev ? development() : serverImports();
      }
      return {
        name: "go-content-mapper:nuxt-client",
        load(id) {
          if (/\.go(?:$|\?)/.test(id)) {
            this.error("Import " + id + " from a Nitro route or server-only Nuxt plugin.");
          }
        },
      };
    },
  });
  nuxt.hook("nitro:init", (nitro) => {
    if (!nitro.options.node) {
      throw new Error("Go imports require a Nitro Node.js deployment.");
    }
    nitro.hooks.hook("rollup:before", (_, config) => {
      config.plugins.unshift(
        {
          name: "go-content-mapper:nuxt-files",
          resolveId(id) {
            if (id.startsWith("file:") && id.endsWith(".go")) {
              return fileURLToPath(id);
            }
          },
        },
        dev ? development() : production(rootDir),
      );
    });
  });
}
