import { AsyncLocalStorage } from "node:async_hooks";

export interface CallOptions {
  signal?: AbortSignal;
  timeout?: { call?: number; stream?: number | false };
}

export interface Listener {
  wrap<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R;
  close(): void;
  readonly closed: Promise<{ error?: unknown }>;
}

export interface Lifetime {
  signal: AbortSignal;
  close(error?: unknown): void;
}

export const lifetime = Symbol.for("go-content-mapper.listener");
const key = Symbol.for("go-content-mapper.options");
const shared = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<CallOptions> };
export const options = (shared[key] ??= new AsyncLocalStorage<CallOptions>());

export function withOptions<A extends unknown[], R>(
  fn: (...args: A) => R,
  settings: CallOptions,
): (...args: A) => R {
  for (const [name, value] of Object.entries(settings.timeout ?? {})) {
    if (name === "stream" && value === false) {
      continue;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 2147483647) {
      throw new RangeError("Invalid " + name + " timeout");
    }
  }
  return (...args) => options.run(settings, fn, ...args);
}

export function createListener(): Listener {
  const controller = new AbortController();
  const done = Promise.withResolvers<{ error?: unknown }>();
  const owner: Lifetime = {
    signal: controller.signal,
    close(error) {
      if (!controller.signal.aborted) {
        controller.abort(error);
        done.resolve(error === undefined ? {} : { error });
      }
    },
  };
  return {
    wrap<A extends unknown[], R>(fn: (...args: A) => R) {
      owner.signal.throwIfAborted();
      return Object.assign((...args: A) => fn(...args), { [lifetime]: owner });
    },
    close: () => owner.close(),
    closed: done.promise,
  };
}
