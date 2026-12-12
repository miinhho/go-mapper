import { fileURLToPath } from "node:url";
import type { Signature } from "../types/signature.js";
import type { WorkerModule } from "../contract.js";
import { createWorker } from "./worker-session.js";

const workers = new Map<
  string,
  {
    signatures: Map<string, Signature>;
    worker: ReturnType<typeof createWorker>;
  }
>();

export function bindPrebuilt(url: URL, module: WorkerModule) {
  const binary = fileURLToPath(url);
  let binding = workers.get(binary);
  if (!binding) {
    binding = {
      signatures: new Map(module.signatures.map((signature) => [signature.name, signature])),
      worker: createWorker(() => binary, module),
    };
    workers.set(binary, binding);
  }
  const { signatures, worker } = binding;
  return async (name: string, args: readonly unknown[]) => {
    const signature = signatures.get(name);
    if (!signature) throw new Error("Missing Go export " + name);
    return worker.call(signature, args);
  };
}

process.once("beforeExit", async () => {
  const stopped = await Promise.allSettled([...workers.values()].map(({ worker }) => worker.stop()));
  for (const result of stopped) {
    if (result.status === "rejected") process.emitWarning(result.reason);
  }
});
