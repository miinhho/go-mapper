import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import type { AnalyzedModule, WorkerModule } from "../contract.js";
import { analyze } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWorker } from "../compiler/worker-build.js";
import { executable } from "../compiler/workspace.js";

const runtimeDirectory = fileURLToPath(new URL("../runtime/", import.meta.url));

interface BundledWorker {
  name: string;
  bytes: Uint8Array;
}

async function compileWorker(module: AnalyzedModule): Promise<BundledWorker> {
  const artifact = await buildWorker(module.worker, "connect", { trimpath: true });
  try {
    const bytes = await readFile(artifact.binary);
    const digest = createHash("sha256").update(bytes).digest("hex");
    return { name: `worker-${digest}${executable}`, bytes };
  } finally {
    await artifact.remove();
  }
}

/** Bundle calls to a Go worker. Emit each worker beside the JavaScript that imports it. */
export function goModulePlugin({ emitWorker }: {
  emitWorker(name: string, bytes: Uint8Array): void | Promise<void>;
}): Plugin {
  return {
    name: "go-content-mapper",
    setup(plugin) {
      const packages = new Map<string, Promise<BundledWorker>>();
      plugin.onStart(() => { packages.clear(); });
      plugin.onLoad({ filter: /\.go$/ }, async ({ path }) => {
        const module = analyze(path, { runtime: true, transport: "connect" });
        if (module.names.length === 0) return { contents: moduleSource(module) };
        const key = JSON.stringify([dirname(path), module.package]);
        let artifact = packages.get(key);
        if (!artifact) {
          artifact = compileWorker(module);
          packages.set(key, artifact);
        }
        const { name } = await artifact;
        const metadata: WorkerModule = {
          schema: module.schema,
          signatures: module.signatures.map(({ name, params, result }) => ({ name, params, result })),
        };
        const url = `new URL(${JSON.stringify("./" + name)}, import.meta.url)`;
        return {
          contents: moduleSource(module, {
            imports: 'import { bindPrebuilt } from "./prebuilt.js";',
            expression: `bindPrebuilt(${url}, ${JSON.stringify(metadata)})`,
          }),
          resolveDir: runtimeDirectory,
        };
      });
      plugin.onEnd(async (result) => {
        if (result.errors.length) return;
        for (const { name, bytes } of await Promise.all(packages.values())) await emitWorker(name, bytes);
      });
    },
  };
}
