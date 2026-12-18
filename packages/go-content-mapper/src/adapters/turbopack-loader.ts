import { moduleSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";
import { projectSettings } from "../project/settings.js";
import { markerQuery } from "./next/assets.js";
import { registerImport } from "./next/production.js";

interface LoaderContext {
  resourcePath: string;
  resourceQuery: string;
  getOptions(): { build?: Parameters<typeof registerImport>[0]; marker?: boolean; unsupported?: boolean };
  addDependency(path: string): void;
  addContextDependency(path: string): void;
}

export default async function goLoader(this: LoaderContext): Promise<string> {
  const { build, marker, unsupported: unsupportedRuntime } = this.getOptions();
  if (unsupportedRuntime) {
    throw new Error(
      "Go imports require the Next.js Node.js runtime. Move " + this.resourcePath + " to server code.",
    );
  }
  if (marker) {
    const key = markerQuery.exec(this.resourceQuery)?.[1];
    if (!key) {
      throw new Error("Missing Go mapper binding marker key");
    }
    return key;
  }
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
  if (build && names.length) {
    const settings = projectSettings(process.cwd());
    if (settings.manifest) {
      this.addDependency(settings.manifest);
    }
    return registerImport(build, revision, settings.worker);
  }
  return moduleSource(
    { names, constants, unsupported },
    {
      imports: 'import { bind } from "go-content-mapper/next/development";',
      expression: `bind(${JSON.stringify({ file: path, stamp, module })})`,
    },
  );
}
