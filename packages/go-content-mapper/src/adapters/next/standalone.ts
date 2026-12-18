import { statSync } from "node:fs";
import { cp, mkdir, readFile, lstat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { publishAssets, type Asset } from "../../publication/assets.js";
import { isWorkerFile } from "../../worker-build/filename.js";
import { goOutput } from "./production.js";
import type { WorkerManifest } from "./runtime.js";
import { assetDirectory, removePublicMarkers } from "./assets.js";

export interface NextBuildOutput {
  projectDir: string;
  distDir: string;
  tracingRoot?: string;
  manifest: string | null;
  standalone: boolean;
}

function standaloneDirectory({ projectDir, distDir, tracingRoot }: NextBuildOutput) {
  const appPath = relative(tracingRoot ?? projectDir, projectDir);
  if (isAbsolute(appPath) || appPath === ".." || appPath.startsWith(`..${sep}`)) {
    throw new Error("Next.js outputFileTracingRoot must contain the Go mapper project directory.");
  }
  return join(distDir, "standalone", appPath);
}

export async function cleanMarkers(output: NextBuildOutput, prefix: string) {
  await removePublicMarkers(output.distDir, prefix);
  if (output.standalone) {
    await removePublicMarkers(
      join(standaloneDirectory(output), relative(output.projectDir, output.distDir)),
      prefix,
    );
  }
}

export async function finishBuild(output: NextBuildOutput) {
  const { projectDir, distDir, manifest } = output;
  const assets = new Map<string, Asset>();
  if (manifest !== null) {
    const source = join(projectDir, assetDirectory);
    const contents = await readFile(join(source, manifest));
    const bindings: WorkerManifest = JSON.parse(contents.toString("utf8"));
    const workers = new Set(Object.values(bindings).map(({ file }) => file));
    if (!workers.size || ![...workers].every(isWorkerFile)) {
      throw new Error("Invalid Go worker list in " + manifest);
    }
    assets.set(manifest, { contents, executable: false });
    for (const name of ["mapper.node", ...workers]) {
      const file = join(source, name);
      if (!(await lstat(file)).isFile()) {
        throw new Error("Expected Go build file " + file);
      }
      if (output.standalone) {
        assets.set(name, { contents: await readFile(file), executable: isWorkerFile(name) });
      }
    }
  }
  if (!output.standalone) {
    return;
  }
  const standalone = standaloneDirectory(output);
  if (!statSync(join(standalone, "server.js"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(
      "Could not find the Next.js standalone server. Set outputFileTracingRoot for monorepo output.",
    );
  }

  const destination = join(standalone, assetDirectory);
  await mkdir(dirname(destination), { recursive: true });
  await publishAssets({ destination, lock: destination + ".lock", ...goOutput }, assets);

  const standaloneDist = join(standalone, relative(projectDir, distDir));
  const directories = [
    [join(distDir, "static"), join(standaloneDist, "static")],
    [join(projectDir, "public"), join(standalone, "public")],
  ];
  await Promise.all(
    directories.map(async ([from, to]) => {
      if (statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
        await mkdir(dirname(to), { recursive: true });
        await cp(from, to, { recursive: true });
      }
    }),
  );
}
