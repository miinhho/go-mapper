import { compileSignature } from "../types/compile.js";
import type { WorkerModule } from "../contract.js";
import { connectClient } from "./connect-client.js";
import { invokeWorker, startWorker } from "./worker-process.js";
import type { WorkerSession } from "./worker-process.js";

export function createWorker(
  getBinary: () => string | Promise<string>,
  module: WorkerModule,
  addon = process.env.GO_MAPPER_SHM_ADDON,
) {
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
      .then((binary) =>
        startWorker(
          binary,
          (...options) => connectClient(module, ...options),
          forget,
          addon ? { module, addon } : undefined,
        ),
      );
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
    const worker = await start();
    const result = await invokeWorker(worker, name, inputs);
    return codec.decode(result);
  }

  function stop() {
    stopping ??= shutdown();
    return stopping;
  }

  async function shutdown() {
    // A rejected startup already released the child process.
    const worker = await session?.catch(() => undefined);
    await worker?.stop();
  }

  return { start, call, stop };
}
