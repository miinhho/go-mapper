import { defineConfig } from "@rspack/cli";
import { goModulePlugin } from "go-content-mapper/rspack";

export default defineConfig({
  target: "node",
  entry: "./src/server.ts",
  output: { clean: true, filename: "server.cjs" },
  module: {
    rules: [
      { test: /\.ts$/, loader: "builtin:swc-loader", options: { jsc: { parser: { syntax: "typescript" } } } },
    ],
  },
  plugins: [goModulePlugin()],
});
