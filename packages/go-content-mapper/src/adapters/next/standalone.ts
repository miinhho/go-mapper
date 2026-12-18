import { statSync } from "node:fs";
import { copyFile, cp, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { WorkerManifest } from "../../runtime/prebuilt.js";
import { assetDirectory } from "./assets.js";

export interface StandaloneOutput {
  projectDir: string;
  distDir: string;
  tracingRoot?: string;
  manifest: string | null;
}

export async function stageStandalone({ projectDir, distDir, tracingRoot, manifest }: StandaloneOutput) {
  const appPath = relative(tracingRoot ?? projectDir, projectDir);
  if (isAbsolute(appPath) || appPath === ".." || appPath.startsWith(`..${sep}`)) {
    throw new Error("Next.js outputFileTracingRoot must contain the Go mapper project directory.");
  }
  const standalone = join(distDir, "standalone", appPath);
  if (!statSync(join(standalone, "server.js"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Could not find the Next.js standalone server. Set outputFileTracingRoot for monorepo output.");
  }

  if (manifest !== null) {
    const source = join(projectDir, assetDirectory);
    const destination = join(standalone, assetDirectory);
    const bindings: WorkerManifest = JSON.parse(await readFile(join(source, manifest), "utf8"));
    const workers = new Set(Object.values(bindings).map(({ file }) => file));
    for (const name of workers) {
      if (!/^worker-[a-f0-9]{64}(?:\.exe)?$/.test(name)) {
        throw new Error("Invalid Go worker filename in " + manifest + ": " + name);
      }
    }
    await mkdir(destination, { recursive: true });
    await Promise.all([manifest, "mapper.node", ...workers].map((name) =>
      copyFile(join(source, name), join(destination, name)),
    ));
  }

  const assets = [
    [join(distDir, "static"), join(standalone, relative(projectDir, distDir), "static")],
    [join(projectDir, "public"), join(standalone, "public")],
  ];
  await Promise.all(assets.map(async ([from, to]) => {
    if (statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
      await mkdir(dirname(to), { recursive: true });
      await cp(from, to, { recursive: true });
    }
  }));
}
