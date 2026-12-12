import { fileURLToPath } from "node:url";
import type { Signature, WorkerModule } from "../contract.js";
import { connectClient } from "./transports/connect.js";
import { prepareArguments } from "./values.js";
import { invokeWorker, startWorker } from "./worker-process.js";
import type { WorkerSession } from "./worker-process.js";

const workers = new Map<string, { signatures: Map<string, Signature>; session?: Promise<WorkerSession> }>();

export function bindPrebuilt(url: URL, module: WorkerModule) {
  const binary = fileURLToPath(url);
  let worker = workers.get(binary);
  if (!worker) {
    worker = { signatures: new Map(module.signatures.map((signature) => [signature.name, signature])) };
    workers.set(binary, worker);
  }
  const current = worker;
  return async (name: string, args: readonly unknown[]) => {
    const signature = current.signatures.get(name);
    if (!signature) throw new Error("Missing Go export " + name);
    const inputs = prepareArguments(signature, args);
    if (!current.session) {
      const forget = () => {
        if (current.session === opening) current.session = undefined;
      };
      const opening = startWorker(binary, (...options) => connectClient(module, ...options), forget);
      current.session = opening;
      opening.catch(forget);
    }
    return invokeWorker(await current.session, signature, inputs);
  };
}

process.once("beforeExit", async () => {
  const sessions = await Promise.allSettled([...workers.values()].map((worker) => worker.session));
  const stopped = await Promise.allSettled(sessions.flatMap((result) =>
    result.status === "fulfilled" && result.value ? [result.value.stop()] : []));
  for (const result of stopped) {
    if (result.status === "rejected") process.emitWarning(result.reason);
  }
});
