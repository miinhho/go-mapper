import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkerModule } from "../contract.js";
import type { TimeoutDefaults } from "../settings.js";
import { createWorkerGroup } from "./worker-session.js";

const workers = new Map<string, ReturnType<typeof createWorkerGroup>>();

export function bindPrebuilt(url: URL, module: WorkerModule, offset = 0, defaults?: TimeoutDefaults) {
  return bind(fileURLToPath(url), module, offset, defaults);
}

export function bindBundled(url: URL, module: WorkerModule, offset = 0, defaults?: TimeoutDefaults) {
  const binary = fileURLToPath(url);
  return bind(binary, module, offset, defaults, dirname(binary));
}

function bind(
  binary: string,
  module: WorkerModule,
  offset: number,
  defaults?: TimeoutDefaults,
  native?: string,
) {
  let worker = workers.get(binary);
  if (!worker) {
    worker = createWorkerGroup(() => binary, native, defaults);
    workers.set(binary, worker);
  }

  return worker.bind(module, offset);
}

process.once("beforeExit", async () => {
  const stopped = await Promise.allSettled([...workers.values()].map((worker) => worker.stop()));

  for (const result of stopped) {
    if (result.status === "rejected") {
      process.emitWarning(result.reason);
    }
  }
});
