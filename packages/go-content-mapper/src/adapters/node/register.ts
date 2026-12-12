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
    const transport = process.env.GO_MAPPER_TRANSPORT ?? "json";
    if (transport !== "json" && transport !== "connect") {
      throw new Error("Unknown Go bridge: " + transport);
    }
    const { names, unsupported, ...module } = analyze(path, { runtime: true, transport });
    const source = moduleSource({ names, unsupported }, {
      imports: `import { bind } from ${JSON.stringify(runtime)};`,
      expression: `bind(${JSON.stringify({ path, stamp, transport, module })})`,
    });
    return { format: "module", shortCircuit: true, source };
  },
});
