import { defineConfig } from "@rsbuild/core";
import { goModulePlugin } from "go-content-mapper/rspack";

export default defineConfig({
  source: { entry: { server: "./src/server.ts" } },
  output: { cleanDistPath: true, target: "node", module: false, filename: { js: "[name].cjs" } },
  tools: {
    rspack(config) {
      config.plugins.push(goModulePlugin());
    },
  },
});
