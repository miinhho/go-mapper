import { randomUUID } from "node:crypto";
import { glob, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleRevision } from "../../compiler/analyze.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { moduleSource } from "../../binding/module-source.js";
import { managedOutput, publishAssets, type Asset } from "../../publication/assets.js";
import type { WorkerManifest } from "./runtime.js";
import type { WorkerDefaults } from "../../settings.js";
import { isWorkerFile } from "../../worker-build/filename.js";
import { prebuiltMetadata, WorkerBuild } from "../../worker-build/index.js";
import { assetDirectory, readMarker } from "./assets.js";

export interface BuildInput {
  build: Build;
  isolate: string[];
  project: string;
}

export interface Build {
  worker: WorkerDefaults;
  imports: string;
  manifest: string;
}

export function markerPrefix(build: Build) {
  return digest(build.manifest).slice(0, 32);
}

async function writeRegistration(path: string, revision: BundleRevision) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(revision), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function registerImport(build: Build, revision: BundleRevision) {
  const root = process.cwd();
  const key =
    markerPrefix(build) + digest(relative(root, revision.file) + "\0" + revision.stamp).slice(0, 32);
  await writeRegistration(join(build.imports, `${key}.json`), revision);
  const path = posix.join(assetDirectory, build.manifest);
  const markerFile = fileURLToPath(new URL("./marker.gomarker", import.meta.url));
  const markerPath = relative(dirname(revision.file), markerFile).split(sep).join("/");
  const marker =
    (markerPath.startsWith("../") ? markerPath : "./" + markerPath) + "?go-mapper-binding=" + key;
  const markerImport = `import marker from ${JSON.stringify(marker)};`;
  const { module } = revision;
  // Constants need a live revision check even though they never bind a worker.
  if (!module.names.length) {
    return `${markerImport}\nif (!marker) { throw new Error("Missing Go revision marker"); }\n${moduleSource(module)}`;
  }
  return moduleSource(module, {
    imports: markerImport + '\nimport { bindFromManifest } from "go-content-mapper/next/runtime";',
    expression: `bindFromManifest(${JSON.stringify(path)}, ${JSON.stringify(key)}, ${prebuiltMetadata(module)}, ${JSON.stringify(build.worker)}, marker)`,
  });
}

const isManifest = (name: string) => /^bindings-[a-f0-9-]{36}\.json$/.test(name);
export const goOutput = managedOutput({
  marker: ".go-mapper-build",
  format: "go-content-mapper/next",
  occupied: (directory) => "Refusing to replace unmanaged Next.js Go assets in " + directory,
  valid: (names) =>
    names.includes("mapper.node") &&
    names.filter(isManifest).length === 1 &&
    names.some(isWorkerFile) &&
    names.every((name) => name === "mapper.node" || isWorkerFile(name) || isManifest(name)),
});

export async function compileImports({ build, isolate }: BuildInput, projectDir: string, distDir: string) {
  const registrations = new Set(await readdir(build.imports));
  const keys = new Set<string>();
  const prefix = markerPrefix(build);
  // The persistent compiler can evaluate a loader for a module that never reaches an output.
  for await (const name of glob("**/*.gomarker", { cwd: distDir, exclude: ["cache/**", "standalone/**"] })) {
    const key = await readMarker(join(distDir, name));
    if (!key || !/^[a-f0-9]{64}$/.test(key) || !key.startsWith(prefix)) {
      continue;
    }
    if (!registrations.has(`${key}.json`)) {
      throw new Error("Missing Go loader registration for emitted marker " + key);
    }
    keys.add(key);
  }
  const destination = join(projectDir, assetDirectory);
  const assets = new Map<string, Asset>();
  if (keys.size) {
    await buildAssets(build, new Set(isolate), keys, assets);
  }
  await mkdir(dirname(destination), { recursive: true });
  await publishAssets({ destination, lock: destination + ".lock", ...goOutput }, assets);
  return assets.size ? build.manifest : null;
}

async function buildAssets(
  build: Build,
  isolate: ReadonlySet<string>,
  keys: Set<string>,
  assets: Map<string, Asset>,
) {
  const revisions = await Promise.all(
    [...keys].map(async (key) => {
      const revision: BundleRevision = JSON.parse(await readFile(join(build.imports, `${key}.json`), "utf8"));
      return { key, revision };
    }),
  );
  const plan = new WorkerBuild(
    { isolate, worker: build.worker },
    revisions.map(({ revision }) => revision),
  );
  const functions = revisions.filter(({ revision }) => revision.module.names.length);
  if (!functions.length) {
    return;
  }
  const addon = await readFile(join(nativeDirectory(), "mapper.node"));
  assets.set("mapper.node", { contents: addon, executable: false });
  const manifest: WorkerManifest = {};
  for (const { key, revision } of functions) {
    const { id, offset } = plan.binding(revision.file);
    const { fileName, contents } = await plan.artifact(id);
    assets.set(fileName, { contents, executable: true });
    manifest[key] = { file: fileName, offset };
  }
  assets.set(build.manifest, { contents: Buffer.from(JSON.stringify(manifest)), executable: false });
}
