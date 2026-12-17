import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../../compiler/analyze.js";
import { moduleSource } from "../../compiler/module-source.js";
import { pinConstants } from "./constants.js";

const runtime = new URL("./binding.js", import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    const file = new URL(url);
    if (file.protocol !== "file:" || !file.pathname.endsWith(".go")) {
      return nextLoad(url, context);
    }

    const path = fileURLToPath(file);
    const {
      file: sourceFile,
      stamp,
      module: {
        names,
        constants,
        unsupported,
        stamp: _stamp,
        watchDirs: _watchDirs,
        watchFiles: _watchFiles,
        ...module
      },
    } = analyzeRevision(path);
    if (constants?.length && module.constantDigest) {
      pinConstants(sourceFile, module.constantDigest);
    }
    const source = moduleSource(
      { names, constants, unsupported },
      {
        imports: `import { bind } from ${JSON.stringify(runtime)};`,
        expression: `bind(${JSON.stringify({ path, stamp, module })})`,
      },
    );
    return { format: "module", shortCircuit: true, source };
  },
});
