import type { Signature } from "../types/signature.js";
import type { WorkerModule } from "../contract.js";
import { connectClient } from "./connect-client.js";
import { prepareArguments } from "./protobuf.js";
import { invokeWorker, startWorker } from "./worker-process.js";
import type { WorkerSession } from "./worker-process.js";

export function createWorker(getBinary: () => string | Promise<string>, module: WorkerModule) {
  let session: Promise<WorkerSession> | undefined;
  let stopping: Promise<void> | undefined;

  function start(): Promise<WorkerSession> {
    if (stopping) return Promise.reject(new Error("Go worker has been closed"));
    if (session) return session;

    const forget = () => {
      if (session === opening) session = undefined;
    };
    const opening = Promise.resolve()
      .then(getBinary)
      .then((binary) => startWorker(binary, (...options) => connectClient(module, ...options), forget));
    session = opening;
    opening.catch(forget);
    return opening;
  }

  async function call(signature: Signature, args: readonly unknown[]) {
    const inputs = prepareArguments(signature, args);
    return invokeWorker(await start(), signature, inputs);
  }

  function stop() {
    return (stopping ??=
      session?.then(
        (worker) => worker.stop(),
        () => {},
      ) ?? Promise.resolve());
  }

  return { start, call, stop };
}
