import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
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

await mkdir(new URL("dist/adapters/next/", installed), { recursive: true });
await copyFile(
  new URL("src/adapters/next/marker.gomarker", workspace),
  new URL("dist/adapters/next/marker.gomarker", installed),
);
for (const path of [
  "adapters/next/assets",
  "adapters/next/build",
  "adapters/next/index",
  "adapters/next/production",
  "adapters/next/standalone",
  "adapters/turbopack-loader",
  "cli/index",
  "worker-build/index",
  "runtime/prebuilt",
]) {
  const source = await readFile(new URL(`src/${path}.ts`, workspace), "utf8");
  await writeFile(new URL(`dist/${path}.js`, installed), stripTypeScriptTypes(source, { mode: "transform" }));
}
for (const name of ["./next", "./turbopack-loader", "./source-runtime", "./bundled-runtime"]) {
  manifest.exports[name] = workspaceExports[name];
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
