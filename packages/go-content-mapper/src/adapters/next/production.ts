import { randomUUID } from "node:crypto";
import { glob, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleRevision } from "../../compiler/analyze.js";
import { executable } from "../../compiler/workspace.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import type { WorkerManifest } from "../../runtime/prebuilt.js";
import type { WorkerDefaults } from "../../settings.js";
import { prebuiltSource, WorkerBuild } from "../../worker-build/index.js";
import { assetDirectory, readMarker, type PublicMarker } from "./assets.js";

interface Build {
  imports: string;
  manifest: string;
}

function markerPrefix(build: Build) {
  return digest(build.manifest).slice(0, 32);
}

async function writeAsset(path: string, contents: string | Uint8Array, mode: number) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function registerImport(build: Build, revision: BundleRevision, defaults: WorkerDefaults) {
  const root = process.cwd();
  const key = markerPrefix(build) + digest(build.manifest + "\0" + relative(root, revision.file)).slice(32);
  await writeAsset(join(build.imports, `${key}.json`), JSON.stringify(revision), 0o600);
  const path = posix.join(assetDirectory, build.manifest);
  const markerFile = fileURLToPath(new URL("./marker.gomarker", import.meta.url));
  const markerPath = relative(dirname(revision.file), markerFile).split(sep).join("/");
  const marker = (markerPath.startsWith(".") ? markerPath : "./" + markerPath) + "?go-mapper-binding=" + key;
  return prebuiltSource(revision, { kind: "manifest", path, key, marker }, defaults);
}

export async function compileImports(build: Build, projectDir: string, distDir: string) {
  const registrations = new Set(await readdir(build.imports));
  const keys = new Set<string>();
  const publicMarkers: PublicMarker[] = [];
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
    const path = name.split(sep).join("/");
    if (path.startsWith("static/")) {
      publicMarkers.push({ path, key });
    }
  }
  if (!keys.size) {
    return { manifest: null, publicMarkers };
  }
  const revisions = await Promise.all([...keys].map(async (key) => {
    const revision: BundleRevision = JSON.parse(await readFile(join(build.imports, `${key}.json`), "utf8"));
    return { key, revision };
  }));
  const plan = new WorkerBuild(projectSettings(projectDir), revisions.map(({ revision }) => revision));
  const output = join(projectDir, assetDirectory);
  await mkdir(output, { recursive: true });
  const addon = await readFile(join(nativeDirectory(), "mapper.node"));
  await writeAsset(join(output, "mapper.node"), addon, 0o644);
  const files = new Map<string, string>();
  const manifest: WorkerManifest = {};
  for (const { key, revision } of revisions) {
    const { id, offset } = plan.binding(revision.file);
    let file = files.get(id);
    if (!file) {
      const binary = await plan.compile(id);
      file = `worker-${digest(binary)}${executable}`;
      await writeAsset(join(output, file), binary, 0o755);
      files.set(id, file);
    }
    manifest[key] = { file, offset };
  }
  await writeAsset(join(output, build.manifest), JSON.stringify(manifest), 0o644);
  return { manifest: build.manifest, publicMarkers };
}
