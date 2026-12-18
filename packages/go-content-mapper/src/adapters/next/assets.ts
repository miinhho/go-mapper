import { glob, lstat, mkdir, readFile, unlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { publishAssets, type Asset, type OutputFormat } from "../../publication/assets.js";
import { isWorkerFile } from "../../worker-build/filename.js";

export const assetDirectory = ".go-mapper/turbopack";
export const markerRule = "*.gomarker";
export const markerQuery = /^\?go-mapper-binding=([a-f0-9]{64})$/;

const manifestPattern = /^bindings-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.json$/;
export const goOutput: OutputFormat = {
  marker: ".go-mapper-build",
  format: "go-content-mapper/next",
  occupied: (directory) => "Refusing to replace unmanaged Next.js Go assets in " + directory,
  valid(names) {
    const manifests = names.filter((name) => manifestPattern.test(name));
    return (
      manifests.length === 1 &&
      names.includes("mapper.node") &&
      names.some(isWorkerFile) &&
      names.every((name) => name === "mapper.node" || name === manifests[0] || isWorkerFile(name))
    );
  },
};

export async function publishWorkers(root: string, assets: ReadonlyMap<string, Asset>) {
  const destination = join(root, assetDirectory);
  await mkdir(dirname(destination), { recursive: true });
  await publishAssets({ destination, lock: destination + ".lock", ...goOutput }, assets);
}

export function markerSource(relativePath: string, key: string) {
  const path = relativePath.split(sep).join("/");
  const specifier = (path.startsWith("../") ? path : "./" + path) + "?go-mapper-binding=" + key;
  // Keep a live asset reference even for modules that only export constants.
  return `import marker from ${JSON.stringify(specifier)};\nif (!marker) { throw new Error("Missing Go revision marker"); }`;
}

export async function readMarker(path: string, prefix: string) {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  if (entry?.isFile() && entry.size === 64) {
    const key = await readFile(path, "utf8");
    if (key.startsWith(prefix) && /^[a-f0-9]{64}$/.test(key)) {
      return key;
    }
  }
}

// Scan on exit too: a failed compile can leave markers before the Next hook ever runs.
export async function removePublicMarkers(distDir: string, prefix: string) {
  for await (const name of glob("**/*.gomarker", { cwd: join(distDir, "static") })) {
    const file = join(distDir, "static", name);
    if (await readMarker(file, prefix)) {
      await unlink(file);
    }
  }
}
