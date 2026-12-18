import { randomUUID } from "node:crypto";
import { glob, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleRevision } from "../../compiler/analyze.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import { existingFiles, publishAssets, verifyAssets, type Asset } from "../../publication/assets.js";
import type { WorkerManifest } from "./runtime.js";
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

async function writeRegistration(path: string, revision: BundleRevision) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(revision), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function registerImport(build: Build, revision: BundleRevision, defaults: WorkerDefaults) {
  const root = process.cwd();
  const key =
    markerPrefix(build) + digest(relative(root, revision.file) + "\0" + revision.stamp).slice(0, 32);
  await writeRegistration(join(build.imports, `${key}.json`), revision);
  const path = posix.join(assetDirectory, build.manifest);
  const markerFile = fileURLToPath(new URL("./marker.gomarker", import.meta.url));
  const markerPath = relative(dirname(revision.file), markerFile).split(sep).join("/");
  const marker = (markerPath.startsWith(".") ? markerPath : "./" + markerPath) + "?go-mapper-binding=" + key;
  return prebuiltSource(revision, { kind: "manifest", path, key, marker }, defaults);
}

const marker = ".go-mapper-build";
const format = "go-content-mapper/next";

async function hasPrevious(directory: string) {
  const occupied = new Error("Refusing to replace unmanaged Next.js Go assets in " + directory);
  const names = await existingFiles(directory, occupied);
  if (!names) {
    return false;
  }
  if (!names.includes(marker)) {
    throw occupied;
  }
  const previous = JSON.parse(await readFile(join(directory, marker), "utf8"));
  if (previous.format !== format) {
    throw occupied;
  }
  await verifyAssets(
    directory,
    names.filter((name) => name !== marker),
    previous.hashes,
    occupied,
  );
  return true;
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
  const destination = join(projectDir, assetDirectory);
  const assets = new Map<string, Asset>();
  if (keys.size) {
    await buildAssets(build, projectDir, keys, assets);
  }
  await mkdir(dirname(destination), { recursive: true });
  await publishAssets({ destination, lock: destination + ".lock", marker, format, hasPrevious }, assets);
  return { manifest: keys.size ? build.manifest : null, publicMarkers };
}

async function buildAssets(build: Build, projectDir: string, keys: Set<string>, assets: Map<string, Asset>) {
  const revisions = await Promise.all(
    [...keys].map(async (key) => {
      const revision: BundleRevision = JSON.parse(await readFile(join(build.imports, `${key}.json`), "utf8"));
      return { key, revision };
    }),
  );
  const plan = new WorkerBuild(
    projectSettings(projectDir),
    revisions.map(({ revision }) => revision),
  );
  const addon = await readFile(join(nativeDirectory(), "mapper.node"));
  assets.set("mapper.node", { contents: addon, executable: false });
  const manifest: WorkerManifest = {};
  for (const { key, revision } of revisions) {
    const { id, offset } = plan.binding(revision.file);
    const { fileName, contents } = await plan.artifact(id);
    assets.set(fileName, { contents, executable: true });
    manifest[key] = { file: fileName, offset };
  }
  assets.set(build.manifest, { contents: Buffer.from(JSON.stringify(manifest)), executable: false });
}
