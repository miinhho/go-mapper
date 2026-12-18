import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { moduleSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";
import { digest } from "../digest.js";
import { nativeDirectory } from "../platform/platform.js";
import { projectSettings } from "../project/settings.js";
import { WorkerBuild } from "../worker-build/index.js";
import { assetDirectory } from "./next/assets.js";

interface LoaderContext {
  resourcePath: string;
  getOptions(): { prebuilt?: boolean };
  addDependency(path: string): void;
  addContextDependency(path: string): void;
}

async function writeAsset(path: string, contents: Uint8Array, mode: number) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export default async function goLoader(this: LoaderContext): Promise<string> {
  const revision = analyzeBundle(this.resourcePath);
  const {
    file: path,
    stamp,
    module: { names, constants, unsupported, watchFiles, watchDirs, stamp: _stamp, ...module },
  } = revision;
  for (const file of watchFiles) {
    this.addDependency(file);
  }
  for (const directory of watchDirs) {
    this.addContextDependency(directory);
  }
  if (this.getOptions().prebuilt && names.length) {
    const settings = projectSettings(process.cwd());
    if (settings.manifest) {
      this.addDependency(settings.manifest);
    }
    const build = new WorkerBuild(settings, [revision]);
    const result = await build.module(path, async ({ id, extension }) => {
      const binary = await build.compile(id);
      const directory = join(process.cwd(), assetDirectory);
      const filename = `worker-${digest(binary)}${extension}`;
      await mkdir(directory, { recursive: true });
      await Promise.all([
        writeAsset(join(directory, filename), binary, 0o755),
        readFile(join(nativeDirectory(), "mapper.node")).then((native) =>
          writeAsset(join(directory, "mapper.node"), native, 0o644),
        ),
      ]);
      return { kind: "project", path: posix.join(assetDirectory, filename) };
    });
    return result.contents;
  }
  return moduleSource(
    { names, constants, unsupported },
    {
      imports: 'import { bind } from "go-content-mapper/source-runtime";',
      expression: `bind(${JSON.stringify({ path, stamp, module })})`,
    },
  );
}
