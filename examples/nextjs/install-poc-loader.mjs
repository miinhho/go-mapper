import { readFile, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const workspace = new URL("../../packages/go-content-mapper/", import.meta.url);
const installed = new URL("./node_modules/go-content-mapper/", import.meta.url);
const manifestPath = new URL("package.json", installed);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const { exports: workspaceExports, version } = JSON.parse(
  await readFile(new URL("package.json", workspace), "utf8"),
);

if (manifest.version !== version) {
  throw new Error(`The PoC requires go-content-mapper ${version}.`);
}

const loader = await readFile(new URL("src/adapters/turbopack-loader.ts", workspace), "utf8");
await writeFile(new URL(workspaceExports["./turbopack-loader"], installed), stripTypeScriptTypes(loader));
for (const name of ["./turbopack-loader", "./source-runtime"]) {
  manifest.exports[name] = workspaceExports[name];
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
