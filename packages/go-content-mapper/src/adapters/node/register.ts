import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { analyze } from "../../compiler/analyze.js";
import { moduleSource } from "../../compiler/module-source.js";
import { packageStamp } from "../../compiler/sources.js";

const runtime = new URL("./binding.js", import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    const file = new URL(url);
    if (file.protocol !== "file:" || !file.pathname.endsWith(".go")) {
      return nextLoad(url, context);
    }

    const path = fileURLToPath(file);
    const stamp = packageStamp(path);
    const { names, unsupported, ...module } = analyze(path, { runtime: true });
    const source = moduleSource(
      { names, unsupported },
      {
        imports: `import { bind } from ${JSON.stringify(runtime)};`,
        expression: `bind(${JSON.stringify({ path, stamp, module })})`,
      },
    );
    return { format: "module", shortCircuit: true, source };
  },
});
