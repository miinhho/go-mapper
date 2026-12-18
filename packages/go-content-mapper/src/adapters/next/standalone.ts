import { statSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { assetDirectory } from "./assets.js";

export async function stageStandalone({ projectDir, distDir, tracingRoot }: {
  projectDir: string;
  distDir: string;
  tracingRoot?: string;
}) {
  const standalone = join(distDir, "standalone", relative(tracingRoot ?? projectDir, projectDir));
  if (!statSync(join(standalone, "server.js"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Could not find the Next.js standalone server. Set outputFileTracingRoot for monorepo output.");
  }
  const assets = [
    [join(projectDir, assetDirectory), join(standalone, assetDirectory)],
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
