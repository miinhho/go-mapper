import { copyFile, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["electron"],
  outdir: "dist",
  assetNames: "go/[name]-[hash]",
  // In a packaged app, main.js lives inside app.asar and the worker lives beside it.
  publicPath: process.argv.includes("--packaged") ? "../app.asar.unpacked" : undefined,
  plugins: [goModulePlugin()],
});

await build({
  entryPoints: ["src/preload.ts"],
  bundle: true,
  format: "cjs",
  external: ["electron"],
  outfile: "dist/preload.cjs",
});

await build({
  entryPoints: ["src/renderer/renderer.tsx", "src/renderer/ticket.css"],
  bundle: true,
  platform: "browser",
  minify: !process.argv.includes("--dev"),
  outdir: "dist",
});

await copyFile("src/index.html", "dist/index.html");
const app = { name: "tickets", version: "1.0.0", type: "module", main: "main.js" };
await writeFile("dist/package.json", JSON.stringify(app));
