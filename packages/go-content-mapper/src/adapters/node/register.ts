import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { analyzeRevision } from "../../compiler/analyze.js";
import { developmentSource } from "../../binding/module-source.js";
import { pinConstants } from "./constants.js";

const runtime = new URL("./binding.js", import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    const file = new URL(url);
    if (file.protocol !== "file:" || !file.pathname.endsWith(".go")) {
      return nextLoad(url, context);
    }

    const path = fileURLToPath(file);
    const { file: sourceFile, stamp, module } = analyzeRevision(path);
    if (module.constants?.length && module.constantDigest) {
      pinConstants(sourceFile, module.constantDigest);
    }
    const source = developmentSource(module, { path }, stamp, runtime);
    return { format: "module", shortCircuit: true, source };
  },
});
