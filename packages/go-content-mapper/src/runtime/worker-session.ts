import { options } from "./options.js";
import { isDeepStrictEqual } from "node:util";
import type { WorkerModule } from "../contract.js";
import type { WorkerDefaults } from "../settings.js";
import { compileSignature } from "../types/compile.js";
import { invokeWorker, protobufClient, withAbort } from "./client.js";
import { subscription } from "./subscription.js";
import { startWorker } from "./worker-process.js";
import type { ClientFactory, WorkerClient, WorkerSession } from "./worker-process.js";

type Binary = () => string | Promise<string>;
type Call = (name: string, args: readonly unknown[]) => Promise<unknown> | AsyncIterableIterator<unknown>;
type Acquire = () => () => void;

type WorkerState =
  | { kind: "idle" }
  | { kind: "session"; ready: Promise<WorkerSession> }
  | { kind: "releasing" | "closed"; done: Promise<void> };

function lifecycle(getBinary: Binary, connect: ClientFactory, native?: string, defaults?: WorkerDefaults) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let state: WorkerState = { kind: "idle" };

  function start(): Promise<WorkerSession> {
    if (state.kind === "closed") {
      return Promise.reject(signal.reason);
    }
    if (state.kind === "session") {
      return state.ready;
    }

    const forget = () => {
      if (state.kind === "session" && state.ready === ready) {
        state = { kind: "idle" };
      }
    };
    const launch = async () => {
      const binary = await withAbort(signal, getBinary);
      signal.throwIfAborted();
      return startWorker(binary, connect, forget, native, defaults, signal);
    };

    // Calls arriving during shutdown share the same queued launch.
    const ready = state.kind === "releasing" ? state.done.then(launch) : launch();
    state = { kind: "session", ready };
    ready.catch(forget);
    return ready;
  }

  function release() {
    if (state.kind === "idle") {
      return;
    }
    if (state.kind !== "session") {
      return state.done;
    }

    // Failed startup already cleaned up its child.
    const done = state.ready
      .then(
        (worker) => worker.stop(),
        () => undefined,
      )
      .finally(() => {
        if (state.kind === "releasing" && state.done === done) {
          state = { kind: "idle" };
        }
      });
    state = { kind: "releasing", done };
    return done;
  }

  function stop() {
    if (state.kind === "closed") {
      return state.done;
    }
    const done = release() ?? Promise.resolve();
    state = { kind: "closed", done };
    lifetime.abort(new Error("Go worker has been closed"));
    return done;
  }

  return { start, stop, release, signal };
}

export type Observer = { signal: AbortSignal; yieldItem: (item: unknown) => Promise<void> };
type Dispatch = (name: string, args: readonly unknown[], observer?: Observer) => Promise<unknown>;

export function isIterator({ iterator }: WorkerModule["signatures"][number]) {
  return iterator !== undefined;
}

export function bindCalls(module: WorkerModule, dispatch: Dispatch): Call {
  const iterators = new Set(module.signatures.filter(isIterator).map(({ name }) => name));
  return (name, args) => {
    const settings = options.getStore();
    return iterators.has(name)
      ? subscription((signal, yieldItem) =>
          settings
            ? options.run(settings, dispatch, name, args, { signal, yieldItem })
            : dispatch(name, args, { signal, yieldItem }),
        )
      : dispatch(name, args);
  };
}

function bindOutputs(
  name: string,
  outputs: ReturnType<typeof compileSignature>["outputs"],
  targets: ReturnType<typeof compileSignature>["targets"],
  args: readonly unknown[],
  observer?: Observer,
) {
  if (!observer && !targets.length) {
    return undefined;
  }
  for (const { kind, index } of targets) {
    const arg = args[index];
    if (kind === "iterator") {
      if (typeof (arg as AsyncIterable<unknown>)?.[Symbol.asyncIterator] !== "function") {
        throw new TypeError(name + " requires an AsyncIterable at argument " + (index + 1));
      }
    } else if (typeof arg !== "function") {
      throw new TypeError(name + " requires a callback at argument " + (index + 1));
    }
  }
  return { outputs, targets, args, subscription: observer?.signal, yieldItem: observer?.yieldItem };
}

function bindPackage(
  module: WorkerModule,
  worker: ReturnType<typeof lifecycle>,
  acquire?: Acquire,
  offset?: number,
): Dispatch {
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

  return async (name, args, observer) => {
    const method = codecs.get(name);
    if (!method) {
      throw new Error("Missing Go export " + name);
    }
    const { key, codec } = method;

    const external = options.getStore()?.signal;
    const signal =
      external && observer ? AbortSignal.any([external, observer.signal]) : (external ?? observer?.signal);
    signal?.throwIfAborted();
    const release = acquire?.();
    try {
      // Capture arguments and callbacks before yielding to worker startup.
      const inputs = codec.encode(args);
      const consumer = bindOutputs(name, codec.outputs, codec.targets, args, observer);
      const session = signal ? await withAbort(signal, worker.start) : await worker.start();
      worker.signal.throwIfAborted();
      const result = await invokeWorker(session, key, inputs, consumer);
      return codec.decode(result);
    } finally {
      release?.();
    }
  };
}

export function createWorker(
  getBinary: Binary,
  module: WorkerModule,
  native?: string,
  defaults?: WorkerDefaults,
  acquire?: Acquire,
) {
  const worker = lifecycle(getBinary, (client) => protobufClient(module, client), native, defaults);
  return {
    start: worker.start,
    stop: worker.stop,
    signal: worker.signal,
    call: bindPackage(module, worker, acquire),
  };
}

export function createWorkerGroup(getBinary: Binary, native?: string, defaults?: WorkerDefaults) {
  const packages = new Map<number, { module: WorkerModule; call: Call }>();
  const routes = new Map<string, { name: string; offset: number; module: WorkerModule }>();

  // A late import can register a package after the binary has started. Each
  // process generation gets fresh clients backed by its own native handle.
  const connect: ClientFactory = (client) => {
    const clients = new Map<number, WorkerClient>();
    return (key, inputs, signal, scope) => {
      const route = routes.get(key);
      if (!route) {
        throw new Error("Unknown Go worker method " + key);
      }
      let send = clients.get(route.offset);
      if (!send) {
        send = protobufClient(route.module, client, route.offset);
        clients.set(route.offset, send);
      }
      return send(route.name, inputs, signal, scope);
    };
  };
  const worker = lifecycle(getBinary, connect, native, defaults);
  let active = 0;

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

    const dispatch = bindPackage(
      module,
      worker,
      () => {
        active++;
        return () => {
          active--;
        };
      },
      offset,
    );
    const call = bindCalls(module, dispatch);
    module.signatures.forEach(({ name }, index) => {
      routes.set(String(offset + index), { name, offset, module });
    });
    packages.set(offset, { module, call });
    return call;
  }

  function releaseIdle() {
    // An earlier beforeExit listener may already have started another call.
    if (!active) {
      return worker.release();
    }
  }

  const { start, stop, signal } = worker;
  return { start, stop, signal, releaseIdle, bind };
}
