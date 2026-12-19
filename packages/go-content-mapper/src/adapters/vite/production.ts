import { posix } from "node:path";
import type { Plugin } from "vite";
import { analyzeBundle } from "../../compiler/analyze.js";
import { serverBundle } from "../server-bundle.js";

export function production(): Plugin {
  const bundle = serverBundle((chunk, file) => posix.relative(posix.dirname(chunk), file));
  return {
    name: "go-content-mapper:build",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "ssr",
    enforce: "pre",
    ...bundle.hooks,
    buildStart() {
      const { root, build } = this.environment.config;
      bundle.start(root, build.emitAssets);
    },
    load(id) {
      if (id.endsWith(".go")) {
        return bundle.load(this, id, analyzeBundle(id));
      }
    },
  };
}
