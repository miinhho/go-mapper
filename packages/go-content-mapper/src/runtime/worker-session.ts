import { isDeepStrictEqual } from "node:util";
import type { WorkerModule } from "../contract.js";
import type { TimeoutDefaults } from "../settings.js";
import { compileSignature } from "../types/compile.js";
import { protobufClient } from "./client.js";
import { invokeWorker, startWorker } from "./worker-process.js";
import type { ClientFactory, WorkerClient, WorkerSession } from "./worker-process.js";

type Binary = () => string | Promise<string>;
type Call = (name: string, args: readonly unknown[]) => Promise<unknown>;

function lifecycle(getBinary: Binary, connect: ClientFactory, native?: string, defaults?: TimeoutDefaults) {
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
      .then((binary) => startWorker(binary, connect, forget, native, defaults));
    session = opening;
    opening.catch(forget);
    return opening;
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

  return { start, stop };
}

function bindPackage(module: WorkerModule, start: () => Promise<WorkerSession>, offset?: number): Call {
  if (!module.rules) {
    throw new Error("Missing Go type rules. Rebuild the Go worker assets.");
  }

  // Codecs survive restarts. Grouped workers route by method number because
  // two packages may export the same name with different signatures.
  const codecs = new Map(
    module.signatures.map((signature, index) => {
      const key = offset === undefined ? signature.name : String(offset + index);
      return [signature.name, { key, codec: compileSignature(signature, module.rules) }] as const;
    }),
  );

  return async (name, args) => {
    const method = codecs.get(name);
    if (!method) {
      throw new Error("Missing Go export " + name);
    }

    // Snapshot the original arguments before worker startup yields to the caller.
    const inputs = method.codec.encode(args);
    const worker = await start();
    const result = await invokeWorker(worker, method.key, inputs);
    return method.codec.decode(result);
  };
}

export function createWorker(
  getBinary: Binary,
  module: WorkerModule,
  native?: string,
  defaults?: TimeoutDefaults,
) {
  const worker = lifecycle(getBinary, (client) => protobufClient(module, client), native, defaults);
  return { ...worker, call: bindPackage(module, worker.start) };
}

export function createWorkerGroup(getBinary: Binary, native?: string, defaults?: TimeoutDefaults) {
  const packages = new Map<number, { module: WorkerModule; call: Call }>();
  const routes = new Map<string, { name: string; offset: number; module: WorkerModule }>();

  // A late import can register a package after the binary has started. Each
  // process generation gets fresh clients backed by its own native handle.
  const connect: ClientFactory = (client) => {
    const clients = new Map<number, WorkerClient>();
    return (key, inputs, signal) => {
      const route = routes.get(key);
      if (!route) {
        throw new Error("Unknown Go worker method " + key);
      }
      let send = clients.get(route.offset);
      if (!send) {
        send = protobufClient(route.module, client, route.offset);
        clients.set(route.offset, send);
      }
      return send(route.name, inputs, signal);
    };
  };
  const worker = lifecycle(getBinary, connect, native, defaults);

  function bind(module: WorkerModule, offset = 0) {
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 0xffffffff ||
      offset + module.signatures.length > 2 ** 32
    ) {
      throw new RangeError("Invalid Go worker method offset");
    }
    const previous = packages.get(offset);
    if (previous) {
      if (
        previous.module.schema !== module.schema ||
        !isDeepStrictEqual(previous.module.signatures, module.signatures) ||
        !isDeepStrictEqual(previous.module.rules, module.rules)
      ) {
        throw new Error("Conflicting Go worker package at offset " + offset);
      }
      return previous.call;
    }
    if (module.signatures.some((_, index) => routes.has(String(offset + index)))) {
      throw new Error("Overlapping Go worker methods");
    }

    const call = bindPackage(module, worker.start, offset);
    module.signatures.forEach(({ name }, index) => {
      routes.set(String(offset + index), { name, offset, module });
    });
    packages.set(offset, { module, call });
    return call;
  }

  return { ...worker, bind };
}
