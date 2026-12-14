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
  const lifetime = new AbortController();
  let session: Promise<WorkerSession> | undefined;
  let stopping: Promise<void> | undefined;
  let retiring: Promise<void> | undefined;
  let active = 0;

  function start(): Promise<WorkerSession> {
    if (lifetime.signal.aborted) {
      return Promise.reject(lifetime.signal.reason);
    }
    if (session) {
      return session;
    }

    const forget = () => {
      if (session === opening) {
        session = undefined;
      }
    };
    const opening = launch(forget);
    session = opening;
    opening.catch(forget);
    return opening;
  }

  async function launch(forget: () => void) {
    const { signal } = lifetime;
    if (retiring) {
      await retiring;
      signal.throwIfAborted();
    }
    const canceled = Promise.withResolvers<never>();
    const cancel = () => canceled.reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    let binary: string;
    try {
      binary = await Promise.race([Promise.resolve().then(getBinary), canceled.promise]);
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    return startWorker(binary, connect, forget, native, defaults, signal);
  }

  async function invoke(key: string, inputs: Record<string, unknown>) {
    active++;
    try {
      const current = await start();
      lifetime.signal.throwIfAborted();
      return await invokeWorker(current, key, inputs);
    } finally {
      active--;
    }
  }

  async function close(current: Promise<WorkerSession>) {
    // A rejected startup already released the child process.
    const worker = await current.catch(() => undefined);
    await worker?.stop();
  }

  function release() {
    if (session) {
      retiring = close(session).finally(() => {
        retiring = undefined;
      });
      session = undefined;
    }
    return retiring;
  }

  function releaseIdle() {
    // An earlier beforeExit listener may already have started another call.
    if (!active && !stopping) {
      return release();
    }
  }

  function stop() {
    stopping ??= shutdown();
    return stopping;
  }

  async function shutdown() {
    lifetime.abort(new Error("Go worker has been closed"));
    await release();
  }

  return { start, stop, invoke, releaseIdle, signal: lifetime.signal };
}

function bindPackage(module: WorkerModule, worker: ReturnType<typeof lifecycle>, offset?: number): Call {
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
    const result = await worker.invoke(method.key, inputs);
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
  return { start: worker.start, stop: worker.stop, signal: worker.signal, call: bindPackage(module, worker) };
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

    const call = bindPackage(module, worker, offset);
    module.signatures.forEach(({ name }, index) => {
      routes.set(String(offset + index), { name, offset, module });
    });
    packages.set(offset, { module, call });
    return call;
  }

  const { start, stop, signal, releaseIdle } = worker;
  return { start, stop, signal, releaseIdle, bind };
}
