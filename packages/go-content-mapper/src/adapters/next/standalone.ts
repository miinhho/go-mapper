import { statSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Asset } from "../../publication/assets.js";
import { publishWorkers } from "./assets.js";
import type { BuildOutput } from "./session.js";

export function standalonePaths({ projectDir, distDir }: BuildOutput, tracingRoot: string) {
  const appPath = relative(tracingRoot, projectDir);
  if (isAbsolute(appPath) || appPath === ".." || appPath.startsWith(`..${sep}`)) {
    throw new Error("Next.js outputFileTracingRoot must contain the Go mapper project directory.");
  }
  const app = join(distDir, "standalone", appPath);
  return { app, dist: join(app, relative(projectDir, distDir)) };
}

export async function stageStandalone(
  output: BuildOutput,
  tracingRoot: string,
  assets: ReadonlyMap<string, Asset>,
) {
  const { projectDir, distDir } = output;
  const { app: standalone, dist: standaloneDist } = standalonePaths(output, tracingRoot);
  if (!statSync(join(standalone, "server.js"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(
      "Could not find the Next.js standalone server. Set outputFileTracingRoot for monorepo output.",
    );
  }

  await publishWorkers(standalone, assets);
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
