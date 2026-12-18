import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { workerProtocol, type PrebuiltModule } from "../contract.js";
import type { WorkerDefaults } from "../settings.js";
import { createWorkerGroup } from "./worker-session.js";

const workers = new Map<string, ReturnType<typeof createWorkerGroup>>();

export type WorkerManifest = Record<string, { file: string; offset: number }>;

const manifests = new Map<string, WorkerManifest>();

export function bindPrebuilt(url: URL, module: PrebuiltModule, offset: number, defaults: WorkerDefaults) {
  return bind(fileURLToPath(url), module, offset, defaults);
}

export function bindBundled(url: URL, module: PrebuiltModule, offset: number, defaults: WorkerDefaults) {
  const binary = fileURLToPath(url);
  return bind(binary, module, offset, defaults, dirname(binary));
}

export function bindFromManifest(
  path: string,
  key: string,
  module: PrebuiltModule,
  defaults: WorkerDefaults,
  markerUrl: string,
) {
  // The emitted asset marks a live binding during compilation. Only its URL is used here.
  if (typeof markerUrl !== "string" || !markerUrl) {
    throw new Error("Missing Go worker marker for binding " + key);
  }
  const file = resolve(process.cwd(), path);
  let manifest = manifests.get(file);
  if (!manifest) {
    const parsed: WorkerManifest = JSON.parse(readFileSync(file, "utf8"));
    manifests.set(file, parsed);
    manifest = parsed;
  }
  const entry = manifest[key];
  if (!entry) {
    throw new Error("Missing Go worker binding " + key + " in " + path);
  }
  const directory = dirname(file);
  return bind(join(directory, entry.file), module, entry.offset, defaults, directory);
}

function bind(
  binary: string,
  module: PrebuiltModule,
  offset: number,
  defaults: WorkerDefaults,
  native?: string,
) {
  if (module.protocol !== workerProtocol) {
    throw new Error(
      "Incompatible Go worker protocol. Rebuild the application with the installed go-content-mapper.",
    );
  }
  let worker = workers.get(binary);
  if (!worker) {
    worker = createWorkerGroup(() => binary, native, defaults);
    workers.set(binary, worker);
  }

  return worker.bind(module, offset);
}

process.on("beforeExit", () => {
  for (const worker of workers.values()) {
    worker.releaseIdle()?.catch((error) => process.emitWarning(error));
  }
});
