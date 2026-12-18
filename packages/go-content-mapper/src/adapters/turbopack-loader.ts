import { moduleSource } from "../binding/module-source.js";
import { analyzeBundle } from "../compiler/analyze.js";

interface LoaderContext {
  resourcePath: string;
  addDependency(path: string): void;
  addContextDependency(path: string): void;
}

export default function goLoader(this: LoaderContext): string {
  const {
    file: path,
    stamp,
    module: { names, constants, unsupported, watchFiles, watchDirs, stamp: _stamp, ...module },
  } = analyzeBundle(this.resourcePath);
  for (const file of watchFiles) {
    this.addDependency(file);
  }
  for (const directory of watchDirs) {
    this.addContextDependency(directory);
  }
  return moduleSource(
    { names, constants, unsupported },
    {
      imports: 'import { bind } from "go-content-mapper/source-runtime";',
      expression: `bind(${JSON.stringify({ path, stamp, module })})`,
    },
  );
}
