import { randomUUID } from "node:crypto";
import { glob, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleRevision } from "../../compiler/analyze.js";
import { digest } from "../../digest.js";
import { nativeDirectory } from "../../platform/platform.js";
import { moduleSource } from "../../binding/module-source.js";
import type { Asset } from "../../publication/assets.js";
import type { WorkerManifest } from "../manifest.js";
import type { LoaderOptions } from "./session.js";
import { prebuiltMetadata, WorkerBuild } from "../../worker-build/index.js";
import { assetDirectory, markerSource, publishWorkers, readMarker } from "./assets.js";

async function writeRegistration(path: string, revision: BundleRevision) {
  const contents = Buffer.from(JSON.stringify(revision));
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: "wx" });
    try {
      await rename(temporary, path);
    } catch (error) {
      // Windows can deny replacement when another Turbopack loader just published the same revision.
      if ((error as NodeJS.ErrnoException).code !== "EPERM") {
        throw error;
      }
      const published = await readFile(path).catch(() => undefined);
      if (!published?.equals(contents)) {
        throw error;
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function registerImport(build: LoaderOptions, revision: BundleRevision) {
  const root = process.cwd();
  const key = build.prefix + digest(relative(root, revision.file) + "\0" + revision.stamp).slice(0, 32);
  await writeRegistration(join(build.imports, `${key}.json`), revision);
  const path = posix.join(assetDirectory, build.manifest);
  const markerFile = fileURLToPath(new URL("./marker.gomarker", import.meta.url));
  const marker = markerSource(relative(dirname(revision.file), markerFile), key);
  const { module } = revision;
  if (!module.names.length) {
    return marker + "\n" + moduleSource(module);
  }
  return moduleSource(module, {
    imports: marker + '\nimport { bindFromManifest } from "go-content-mapper/next/runtime";',
    expression: `bindFromManifest(${JSON.stringify(path)}, ${JSON.stringify(key)}, ${prebuiltMetadata(module)}, ${JSON.stringify(build.worker)})`,
  });
}

export async function compileImports(
  build: LoaderOptions,
  isolate: string[],
  projectDir: string,
  distDir: string,
) {
  // Turbopack can evaluate cached loaders whose imports no longer reach an output.
  const revisions = new Map<string, BundleRevision>();
  for await (const name of glob("**/*.gomarker", { cwd: distDir, exclude: ["cache/**", "standalone/**"] })) {
    const key = await readMarker(join(distDir, name), build.prefix);
    if (!key || revisions.has(key)) {
      continue;
    }
    try {
      revisions.set(key, JSON.parse(await readFile(join(build.imports, key + ".json"), "utf8")));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("Missing Go loader registration for emitted marker " + key, { cause });
      }
      throw cause;
    }
  }

  // Check every live revision, including modules that only export constants.
  const plan = new WorkerBuild({ isolate: new Set(isolate), worker: build.worker }, revisions.values());
  const assets = new Map<string, Asset>();
  const manifest: WorkerManifest = {};
  for (const [key, revision] of revisions) {
    if (!revision.module.names.length) {
      continue;
    }
    const { id, offset } = plan.binding(revision.file);
    const { fileName, contents } = await plan.artifact(id);
    assets.set(fileName, { contents, executable: true });
    manifest[key] = { file: fileName, offset };
  }
  if (assets.size) {
    const addon = await readFile(join(nativeDirectory(), "mapper.node"));
    assets.set("mapper.node", { contents: addon, executable: false });
    assets.set(build.manifest, { contents: Buffer.from(JSON.stringify(manifest)), executable: false });
  }
  await publishWorkers(projectDir, assets);
  return assets.size ? build.manifest : null;
}
