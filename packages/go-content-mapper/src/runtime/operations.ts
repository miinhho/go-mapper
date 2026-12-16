import { StringValueSchema } from "@bufbuild/protobuf/wkt";
import { create, fromBinary, toBinary, type DescMethod } from "@bufbuild/protobuf";
import type { NativeClient } from "../platform/binding.js";
import type { OperationSpec as Spec } from "../types/compile.js";
import type { Observer } from "./worker-session.js";
import { lifetime, type Lifetime } from "./options.js";
import { Failure, routerFor, type Target } from "./router.js";

type Callback = ((...args: unknown[]) => unknown) & { [lifetime]?: Lifetime };
type Router = ReturnType<typeof routerFor>;

type CallbackSpec = Exclude<Spec, { kind: "iterator" }>;
type Binding =
  | { spec: CallbackSpec; callback: Callback; owner?: Lifetime }
  | { spec: Extract<Spec, { kind: "iterator" }>; source: AsyncIterable<unknown> };
export interface Consumer {
  targets: Binding[];
  subscription?: AbortSignal;
}

export function bindConsumer(
  name: string,
  specs: Spec[],
  args: readonly unknown[],
  observer?: Observer,
): Consumer | undefined {
  if (!specs.length) {
    return;
  }
  const targets = specs.map((spec): Binding => {
    const { index } = spec;
    const arg = args[index];
    if (spec.kind === "iterator") {
      const source = arg as AsyncIterable<unknown>;
      if (typeof source?.[Symbol.asyncIterator] !== "function") {
        throw new TypeError(name + " requires an AsyncIterable at argument " + (index + 1));
      }
      return { spec, source };
    }
    if (spec.kind === "yield") {
      if (!observer) {
        throw new TypeError(name + " requires an iterator");
      }
      return { spec, callback: observer.yieldItem };
    }
    if (typeof arg !== "function") {
      throw new TypeError(name + " requires a callback at argument " + (index + 1));
    }
    const callback = arg as Callback;
    const owner = callback[lifetime];
    owner?.signal.throwIfAborted();
    return { spec, callback, owner };
  });
  return { targets, subscription: observer?.signal };
}

export interface Scope extends Consumer {
  worker: AbortSignal;
  stop: () => Promise<void>;
  abort: (error: unknown) => void;
  timeout: number | false;
  refresh: () => void;
}

// Request kinds defined by internal/binding/remote.go.
const INVOKE = 1,
  NEXT = 2,
  CLOSE = 3,
  YIELD = 4,
  INVOKE_WITH_ERROR = 5,
  NEXT_WITH_ERROR = 6,
  INVALID_LISTENER_RESULT = 7;

function encodeReply(method: DescMethod, spec: Spec) {
  const { encode } = spec;
  if (!encode) {
    return () => undefined;
  }
  const reply = method.input.nestedMessages.find((m) => m.name === "Reply" + spec.index);
  if (!reply) {
    throw new Error("Missing reverse operation schema");
  }
  return (value: unknown) => toBinary(reply, create(reply, encode(value)));
}

// Release once without letting cleanup failures replace the original error.
function discard(iterator: AsyncIterator<unknown>) {
  void Promise.resolve()
    .then(() => iterator.return?.())
    .catch(() => {});
}

function iteratorHandler(
  source: AsyncIterable<unknown>,
  signal: AbortSignal,
  encode: ReturnType<typeof encodeReply>,
): Target["run"] {
  // A Go sequence may be ranged more than once, including by concurrent goroutines.
  const iterators = new Map<number, AsyncIterator<unknown>>();
  signal.addEventListener(
    "abort",
    () => {
      for (const iterator of iterators.values()) {
        discard(iterator);
      }
      iterators.clear();
    },
    { once: true },
  );
  return async (kind, ref) => {
    signal.throwIfAborted();
    let iterator = iterators.get(ref);
    if (kind === CLOSE) {
      iterators.delete(ref);
      await iterator?.return?.();
      return;
    }
    if (kind !== NEXT && kind !== NEXT_WITH_ERROR) {
      throw new Error("Unexpected iterator operation");
    }
    let item: IteratorResult<unknown>;
    try {
      if (!iterator) {
        iterator = source[Symbol.asyncIterator]();
        iterators.set(ref, iterator);
      }
      item = await iterator.next();
    } catch (error) {
      if (iterator && iterators.delete(ref)) {
        discard(iterator);
      }
      throw Failure.rejected(error, kind === NEXT_WITH_ERROR);
    }
    signal.throwIfAborted();
    if (!item || typeof item !== "object") {
      throw new TypeError("Invalid iterator result");
    }
    if (item.done) {
      iterators.delete(ref);
      throw Failure.end();
    }
    return encode(item.value);
  };
}

function callbackHandler(
  method: DescMethod,
  spec: CallbackSpec,
  maxDepth: number,
  callback: Callback,
  signal: AbortSignal,
): Target["run"] {
  const output = method.output.nestedMessages.find((m) => m.name === spec.output);
  if (!output) {
    throw new Error("Missing stream output schema");
  }
  const encode = encodeReply(method, spec);
  const readOptions = { recursionLimit: 3 * maxDepth + 2 };
  return async (kind, _, data) => {
    signal.throwIfAborted();
    if (kind === INVALID_LISTENER_RESULT) {
      throw new TypeError(fromBinary(StringValueSchema, data).value);
    }
    if (spec.kind === "yield" ? kind !== YIELD : kind !== INVOKE && kind !== INVOKE_WITH_ERROR) {
      throw new Error("Unexpected callback operation");
    }
    const args = spec.decode(fromBinary(output, data, readOptions));
    let value: unknown;
    try {
      value = await callback(...args);
    } catch (error) {
      throw Failure.rejected(error, kind === INVOKE_WITH_ERROR);
    }
    signal.throwIfAborted();
    return encode(value);
  };
}

// Keep listener closures independent of the parent call, its signal and other arguments.
function registerListener(
  router: Router,
  owner: Lifetime,
  worker: AbortSignal,
  target: Target,
  registration: AbortController,
) {
  const id = router.register(target, true);
  const ended = () => {
    router.remove(id);
    if (worker.aborted) {
      owner.close(worker.reason);
    }
  };
  target.signal.addEventListener("abort", ended, { once: true });
  return { id, rollback: () => registration.abort() };
}

export function bindOperations(
  native: NativeClient,
  arity: number,
  maxDepth: number,
  method: DescMethod,
  scope: Scope,
  signal: AbortSignal,
) {
  const ids: bigint[] = Array(arity + 1).fill(0n);
  const router = routerFor(native, scope.worker, scope.stop);
  const finished = new AbortController();
  const active = AbortSignal.any([signal, finished.signal]);
  const temporary: number[] = [];
  const rollback: (() => void)[] = [];
  const release = (success: boolean) => {
    finished.abort();
    for (const id of temporary) {
      router.remove(id);
    }
    if (!success) {
      for (const undo of rollback) {
        undo();
      }
    }
  };
  try {
    for (const binding of scope.targets) {
      const { index } = binding.spec;
      let run: Target["run"];
      if ("source" in binding) {
        run = iteratorHandler(binding.source, active, encodeReply(method, binding.spec));
      } else {
        const { spec, callback, owner } = binding;
        if (owner) {
          owner.signal.throwIfAborted();
          const registration = new AbortController();
          const signal = AbortSignal.any([owner.signal, scope.worker, registration.signal]);
          run = callbackHandler(method, spec, maxDepth, callback, signal);
          const listener = registerListener(
            router,
            owner,
            scope.worker,
            {
              signal,
              run,
              timeout: scope.timeout,
              abort: (reason = new Error("Listener callback failed")) => owner.close(reason),
            },
            registration,
          );
          rollback.push(listener.rollback);
          ids[index] = BigInt(listener.id);
          continue;
        }
        run = callbackHandler(method, spec, maxDepth, callback, active);
      }
      const id = router.register(
        { signal: active, run, refresh: scope.refresh, timeout: scope.timeout, abort: scope.abort },
        false,
      );
      temporary.push(id);
      ids[index] = BigInt(id);
    }
    return { ids, release };
  } catch (error) {
    release(false);
    throw error;
  }
}
