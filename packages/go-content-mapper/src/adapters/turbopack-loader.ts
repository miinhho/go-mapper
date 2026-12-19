import { developmentSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";
import { markerQuery } from "./next/assets.js";
import { registerImport } from "./next/production.js";

import type { LoaderOptions } from "./next/session.js";

interface LoaderContext {
  resourcePath: string;
  resourceQuery: string;
  getOptions(): { build?: LoaderOptions; marker?: boolean; unsupported?: boolean };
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
  const { file, stamp, module } = revision;
  for (const path of module.watchFiles) {
    this.addDependency(path);
  }
  for (const directory of module.watchDirs) {
    this.addContextDependency(directory);
  }
  if (build) {
    return registerImport(build, revision);
  }
  return developmentSource(module, { file }, stamp, "go-content-mapper/next/development");
}
