import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { goModulePlugin } from "../adapters/esbuild.js";
import { checkEntry } from "./check-entry.js";
import { publishBundle } from "./publish-bundle.js";

export async function buildApp(entry: string, outDir: string, project?: string) {
  const input = await realpath(resolve(entry));
  const tsconfig = await checkEntry(input, project);
  const { outputFiles } = await build({
    entryPoints: { app: input },
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    write: false,
    outdir: outDir,
    tsconfig,
    outExtension: { ".js": ".mjs" },
    assetNames: "worker-[hash]",
    plugins: [goModulePlugin()],
  });
  await publishBundle(outDir, outputFiles);
  return join(outDir, "app.mjs");
}
