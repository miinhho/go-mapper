import { statSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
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
    let bindings: WorkerManifest | undefined;
    const workerFiles = new Set<string>();
    // Hooks can change the output after compilation. Stage only the bytes we verified.
    await goOutput.verify(source, (name, bytes) => {
      const executable = isWorkerFile(name);
      if (executable) {
        workerFiles.add(name);
      }
      if (name === manifest) {
        bindings = JSON.parse(bytes.toString("utf8"));
      }
      if (output.standalone) {
        assets.set(name, { contents: bytes, executable });
      }
    });
    if (!bindings) {
      throw new Error("Missing Go worker manifest " + manifest);
    }
    const workers = new Set(Object.values(bindings).map(({ file }) => file));
    if (workerFiles.size !== workers.size || ![...workers].every((name) => workerFiles.has(name))) {
      throw new Error("Invalid Go worker list in " + manifest);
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
