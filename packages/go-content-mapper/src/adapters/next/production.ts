import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, posix, relative } from "node:path";
import type { BundleRevision } from "../../compiler/analyze.js";
import { executable } from "../../compiler/workspace.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { projectSettings } from "../../project/settings.js";
import type { WorkerManifest } from "../../runtime/prebuilt.js";
import type { WorkerDefaults } from "../../settings.js";
import { prebuiltSource, WorkerBuild } from "../../worker-build/index.js";
import { assetDirectory } from "./assets.js";

interface Build {
  imports: string;
  manifest: string;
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
  const key = digest(relative(root, revision.file));
  await writeAsset(join(build.imports, `${key}.json`), JSON.stringify(revision), 0o600);
  const path = posix.join(assetDirectory, build.manifest);
  return prebuiltSource(revision, { kind: "manifest", path, key }, defaults);
}

export async function compileImports(build: Build, projectDir: string) {
  const registrations = await readdir(build.imports);
  if (!registrations.length) {
    return null;
  }
  const revisions = await Promise.all(registrations.map(async (name) => {
    const revision: BundleRevision = JSON.parse(await readFile(join(build.imports, name), "utf8"));
    return { key: name.slice(0, -5), revision };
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
  return build.manifest;
}
