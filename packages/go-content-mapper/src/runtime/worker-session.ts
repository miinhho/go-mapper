import { compileSignature } from "../types/compile.js";
import type { WorkerModule } from "../contract.js";
import { connectClient } from "./connect-client.js";
import { invokeWorker, startWorker } from "./worker-process.js";
import type { WorkerSession } from "./worker-process.js";

export function createWorker(getBinary: () => string | Promise<string>, module: WorkerModule) {
  if (!module.rules) {
    throw new Error("Missing Go type rules. Rebuild the Go worker assets.");
  }

  // Both loaders create a worker per revision. Codecs survive process restarts
  // and are replaced with the revision when Go declarations change.
  const codecs = new Map(
    module.signatures.map((signature) => [signature.name, compileSignature(signature, module.rules)]),
  );
  let session: Promise<WorkerSession> | undefined;
  let stopping: Promise<void> | undefined;

  function start(): Promise<WorkerSession> {
    if (stopping) {
      return Promise.reject(new Error("Go worker has been closed"));
    }
    if (session) {
      return session;
    }

    const forget = () => {
      if (session === opening) {
        session = undefined;
      }
    };
    const opening = Promise.resolve()
      .then(getBinary)
      .then((binary) => startWorker(binary, (...options) => connectClient(module, ...options), forget));
    session = opening;
    opening.catch(forget);
    return opening;
  }

  async function call(name: string, args: readonly unknown[]) {
    const codec = codecs.get(name);
    if (!codec) {
      throw new Error("Missing Go export " + name);
    }

    // Snapshot the original arguments before worker startup yields to the caller.
    const inputs = codec.encode(args);
    return codec.decode(await invokeWorker(await start(), name, inputs));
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
