import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkerModule } from "../contract.js";
import { createWorker } from "./worker-session.js";

const workers = new Map<string, ReturnType<typeof createWorker>>();

export function bindPrebuilt(url: URL, module: WorkerModule) {
  return bind(fileURLToPath(url), module);
}

export function bindBundled(url: URL, module: WorkerModule) {
  const binary = fileURLToPath(url);
  return bind(binary, module, dirname(binary));
}

function bind(binary: string, module: WorkerModule, native?: string) {
  let worker = workers.get(binary);
  if (!worker) {
    worker = createWorker(() => binary, module, native);
    workers.set(binary, worker);
  }

  return worker.call;
}

process.once("beforeExit", async () => {
  const stopped = await Promise.allSettled([...workers.values()].map((worker) => worker.stop()));

  for (const result of stopped) {
    if (result.status === "rejected") {
      process.emitWarning(result.reason);
    }
  }
});
