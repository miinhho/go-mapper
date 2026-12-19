import { fileURLToPath, pathToFileURL } from "node:url";
import type { Plugin as RollupPlugin } from "rollup";
import type { Plugin } from "vite";
import { developmentSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";
import { serverBundle } from "./server-bundle.js";

const runtime = new URL("./nuxt-runtime.js", import.meta.url).href;

function analyzeNuxt(id: string) {
  const revision = analyzeBundle(id);
  // Nitro replaces import.meta, process.env and typeof window even inside
  // quoted literals, including during renderChunk. Escape the separators.
  for (const constant of revision.module.constants ?? []) {
    if (constant.literal.startsWith('"')) {
      constant.literal = constant.literal
        .replaceAll(".", "\\u002e")
        .replaceAll(" ", "\\u0020")
        .replaceAll("_", "\\u005f");
    }
  }
  return revision;
}

function development(root: string) {
  // Vite's SSR runner can evaluate the same ESM file again in Nitro's worker.
  // Use Node's module cache so both paths share the session Nitro closes.
  const path = JSON.stringify(fileURLToPath(runtime));
  const imports = `import { createRequire } from "node:module";
const { bind } = createRequire(${path})(${path});`;
  return {
    name: "go-content-mapper:nuxt-dev",
    resolveId(id: string) {
      if (id === runtime) {
        return { id, external: true };
      }
    },
    load(this: { addWatchFile(path: string): void }, id: string) {
      if (!id.endsWith(".go")) {
        return;
      }
      const { module, file, stamp } = analyzeNuxt(id);
      for (const path of [...module.watchFiles, ...module.watchDirs]) {
        this.addWatchFile(path);
      }
      return developmentSource(module, { file, root }, stamp, { imports });
    },
  };
}

function nitroBuild(root: string): RollupPlugin {
  // Nitro resolves import.meta.url against the server entry even in lazy chunks.
  const bundle = serverBundle((_, file) => file);
  return {
    name: "go-content-mapper:nitro",
    ...bundle.hooks,
    buildStart() {
      bundle.start(root, true);
    },
    load(id) {
      if (id.endsWith(".go")) {
        return "";
      }
    },
    // Introduce Rollup file references after Nitro rewrites import.meta.
    transform: {
      order: "post",
      async handler(_, id) {
        if (id.endsWith(".go")) {
          return { code: await bundle.load(this, id, analyzeNuxt(id)), map: null };
        }
      },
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

interface TypeConfig {
  contentMappers?: { package: string; extensions?: string[] }[];
}

function addGoMapper(config: TypeConfig) {
  const mappers = config.contentMappers ?? [];
  if (!mappers.some((mapper) => mapper.package === "go-content-mapper")) {
    config.contentMappers = [...mappers, { package: "go-content-mapper", extensions: [".go"] }];
  }
}

interface Nitro {
  options: { node: boolean; plugins: string[]; typescript: { tsConfig: TypeConfig } };
  hooks: {
    hook(name: "rollup:before", setup: (nitro: unknown, config: { plugins: unknown[] }) => void): void;
  };
}

interface Nuxt {
  options: { rootDir: string; dev: boolean; vite: { plugins?: unknown[] } };
  hook(name: "prepare:types", setup: (context: { tsConfig: TypeConfig }) => void): void;
  hook(name: "nitro:init", setup: (nitro: Nitro) => void): void;
}

export default function goMapper(_: unknown, nuxt: Nuxt) {
  const { rootDir, dev, vite } = nuxt.options;
  nuxt.hook("prepare:types", ({ tsConfig }) => addGoMapper(tsConfig));
  vite.plugins ??= [];
  vite.plugins.push({
    name: "go-content-mapper:nuxt",
    enforce: "pre",
    applyToEnvironment(environment) {
      if (environment.name === "ssr") {
        return dev ? development(rootDir) : serverImports();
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
  } satisfies Plugin);
  nuxt.hook("nitro:init", (nitro) => {
    if (!nitro.options.node) {
      throw new Error("Go imports require a Nitro Node.js deployment.");
    }
    // Nitro 2 writes tsconfig.server.json independently of Nuxt's prepare:types hook.
    addGoMapper(nitro.options.typescript.tsConfig);
    if (dev) {
      nitro.options.plugins.push(runtime);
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
        } satisfies RollupPlugin,
        (dev ? development(rootDir) : nitroBuild(rootDir)) satisfies RollupPlugin,
      );
    });
  });
}
