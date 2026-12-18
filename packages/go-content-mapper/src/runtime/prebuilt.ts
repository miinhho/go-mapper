import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { workerProtocol, type PrebuiltModule } from "../contract.js";
import type { WorkerDefaults } from "../settings.js";
import { createWorkerGroup } from "./worker-session.js";

const workers = new Map<string, ReturnType<typeof createWorkerGroup>>();

export function bindPrebuilt(url: URL, module: PrebuiltModule, offset: number, defaults: WorkerDefaults) {
  return bind(fileURLToPath(url), module, offset, defaults);
}

export function bindBundled(url: URL, module: PrebuiltModule, offset: number, defaults: WorkerDefaults) {
  const binary = fileURLToPath(url);
  return bind(binary, module, offset, defaults, dirname(binary));
}

export function bindFromProject(path: string, module: PrebuiltModule, offset: number, defaults: WorkerDefaults) {
  const binary = resolve(process.cwd(), path);
  return bind(binary, module, offset, defaults, dirname(binary));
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
