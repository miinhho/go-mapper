import { create, fromBinary, toBinary, type DescMethod } from "@bufbuild/protobuf";
import { AsyncLocalStorage } from "node:async_hooks";
import type { NativeClient } from "../platform/binding.js";
import type { WorkerModule } from "../contract.js";

import type { compileSignature } from "../types/compile.js";
import { Path } from "../types/validation.js";
import { lifetime, type Lifetime } from "./options.js";

export const reverse = new AsyncLocalStorage<NativeClient>();
export interface Scope {
  targets: ReturnType<typeof compileSignature>["targets"];
  outputs: ReturnType<typeof compileSignature>["outputs"];
  args: readonly unknown[];
  worker: AbortSignal;
  stop: () => Promise<void>;
  yieldItem?: (item: unknown) => Promise<void>;
  abort: (error: unknown) => void;
  timeout: number | false;
  refresh: () => void;
}
type Target = {
  refresh?: () => void;
  run: (kind: number, ref: number, data: Buffer) => Promise<Uint8Array | undefined>;
  abort: (error: unknown) => void;
  timeout: number | false;
  signal: AbortSignal;
};
const sessions = new WeakMap<NativeClient, Router>();
// Bit 52 of the target ID selects a listener lifetime. Operation IDs use all 53 bits.
const retained = 2 ** 52;
const CLOSE_ITERATOR = 3,
  INVOKE_WITH_ERROR = 5,
  NEXT_WITH_ERROR = 6;
const OK = 0,
  USER_ERROR = 1,
  END = 2,
  FATAL = 3;
class Failure {
  constructor(
    readonly error: unknown,
    readonly status: number,
  ) {}
}

class Router {
  private next = 0;
  private listeners = 0;
  private targets = new Map<number, Target>();
  private replies: { frame: Buffer; target?: Target }[] = [];
  private retry?: NodeJS.Timeout;
  constructor(
    private native: NativeClient,
    private worker: AbortSignal,
    private stop: () => Promise<void>,
  ) {
    native.onOperation(() => this.pump());
    worker.addEventListener(
      "abort",
      () => {
        clearTimeout(this.retry);
        this.replies = [];
        this.targets.clear();
      },
      { once: true },
    );
  }
  register(target: Target, keep: boolean) {
    if (this.next >= retained - 1) {
      throw new Error("Callback ID exhausted");
    }
    const id = ++this.next + (keep ? retained : 0);
    if (keep && this.listeners++ === 0) {
      this.native.keepAlive(true);
    }
    this.targets.set(id, target);
    return id;
  }
  remove(id: number) {
    if (this.targets.delete(id) && id >= retained && --this.listeners === 0 && !this.worker.aborted) {
      this.native.keepAlive(false);
    }
  }
  private flush() {
    while (this.replies.length) {
      const reply = this.replies[0];
      let sent = false;
      try {
        sent = this.native.publish(reply.frame);
      } catch (error) {
        if (reply.frame.length <= 8) {
          throw error;
        }
        // A large reply can exceed the available shared memory. A terminal
        // header still lets Go release its wait without affecting other calls.
        reply.frame = Buffer.from(reply.frame.subarray(0, 8));
        reply.frame[7] = FATAL;
        reply.target?.abort(error);
        continue;
      }
      if (!sent) {
        this.retry ??= setTimeout(() => {
          this.retry = undefined;
          this.pump();
        }, 1);
        return;
      }
      this.replies.shift();
    }
  }
  private fail(error: unknown) {
    // A broken reply channel strands detached Go callbacks until the worker exits.
    void this.stop().catch((e) => process.emitWarning(e));
    this.replies = [];
    for (const target of this.targets.values()) {
      target.abort(error);
    }
    this.targets.clear();
  }
  private pump() {
    if (this.worker.aborted) {
      return;
    }
    try {
      this.flush();
      for (;;) {
        const frame = this.native.receive();
        if (!frame) {
          break;
        }
        if (frame.length < 24) {
          throw new Error("Invalid worker operation");
        }
        void this.dispatch(frame).catch((error) => this.fail(error));
      }
    } catch (error) {
      this.fail(error);
    }
  }
  private async dispatch(frame: Buffer) {
    const kind = frame[7];
    const header = Buffer.from(frame.subarray(0, 8));
    const id = Number(frame.readBigUInt64LE(8));
    const ref = Number(frame.readBigUInt64LE(16));
    const target = this.targets.get(id);
    let status = OK,
      data: Uint8Array | undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeout = Promise.withResolvers<never>();
    const cancel = () => timeout.reject(target?.signal.reason);
    try {
      if (!target) {
        throw new Error("Listener closed");
      }
      target.signal.throwIfAborted();
      target.signal.addEventListener("abort", cancel, { once: true });
      if (target.timeout !== false) {
        timer = setTimeout(
          () => timeout.reject(new DOMException("Go stream timed out", "TimeoutError")),
          target.timeout,
        );
      }
      const result = Promise.resolve().then(() =>
        reverse.run(this.native, () => target.run(kind, ref, frame.subarray(24))),
      );
      data = await Promise.race([result, timeout.promise]);
    } catch (reason) {
      const err = reason instanceof Failure ? reason.error : reason;
      status = reason instanceof Failure ? reason.status : FATAL;
      if (status !== END) {
        try {
          data = Buffer.from(err instanceof Error ? err.message : String(err));
        } catch {
          data = Buffer.from("Callback failed");
        }
      }
      if (status === FATAL && !target?.signal.aborted) {
        target?.abort(err);
      }
    } finally {
      clearTimeout(timer);
      if (!target?.signal.aborted) {
        target?.refresh?.();
      }
      target?.signal.removeEventListener("abort", cancel);
    }
    if (this.worker.aborted || (target?.signal.aborted && id < retained)) {
      return;
    }
    header[7] = status;
    this.replies.push({ frame: data ? Buffer.concat([header, data]) : header, target });
    this.flush();
  }
}

export function bindOperations(
  native: NativeClient,
  module: WorkerModule,
  index: number,
  method: DescMethod,
  scope: Scope,
  signal: AbortSignal,
) {
  const signature = module.signatures[index];
  const { rules } = module;
  const { outputs } = scope;
  const ids: bigint[] = Array(signature.params.length + 1).fill(0n);
  let router = sessions.get(native);
  if (!router) {
    router = new Router(native, scope.worker, scope.stop);
    sessions.set(native, router);
  }
  const finished = new AbortController();
  const active = AbortSignal.any([signal, finished.signal]);
  const cleanup: (() => void)[] = [];
  const registrations: (() => void)[] = [];
  function release(success: boolean) {
    // A Go-side failure can complete the request while other handlers are waiting.
    finished.abort();
    for (const fn of cleanup) {
      fn();
    }
    if (!success) {
      for (const fn of registrations) {
        fn();
      }
    }
  }
  try {
    for (let i = 0; i < ids.length; i++) {
      const param = signature.params[i];
      const yieldOnly = i === signature.params.length && !!signature.iterator;
      if (!yieldOnly && param?.kind !== "callback" && param?.kind !== "iterator") {
        continue;
      }
      const arg = scope.args[i];
      const input = param?.kind === "iterator";
      const callback = arg as ((...args: unknown[]) => unknown) & { [lifetime]?: Lifetime };
      const owner = !yieldOnly && !input ? callback[lifetime] : undefined;
      owner?.signal.throwIfAborted();
      const refresh = owner ? undefined : scope.refresh;
      const yieldItem = yieldOnly ? scope.yieldItem : undefined;
      // Registration can fail after Go has already entered the listener.
      // Abort just this target in that case, leaving other registrations intact.
      const registration = owner && new AbortController();
      const targetSignal =
        owner && registration ? AbortSignal.any([owner.signal, scope.worker, registration.signal]) : active;
      const abort = owner
        ? (error: unknown) => {
            if (!registration?.signal.aborted) {
              owner.close(error);
            }
          }
        : scope.abort;
      const output = outputs.find((o) => o.argument === (yieldOnly ? undefined : i));
      const reply = method.input.nestedMessages.find((m) => m.name === "Reply" + i);
      const codecs = scope.targets.find((t) => t.index === i)?.codecs ?? [];
      const iterators = new Map<number, AsyncIterator<unknown>>();
      const run = async (kind: number, ref: number, data: Buffer) => {
        targetSignal.throwIfAborted();
        refresh?.();
        let value: unknown;
        const recoverable = kind === INVOKE_WITH_ERROR || kind === NEXT_WITH_ERROR;
        if (input) {
          let item: IteratorResult<unknown>;
          try {
            let it = iterators.get(ref);
            if (kind === CLOSE_ITERATOR) {
              iterators.delete(ref);
              await it?.return?.();
              return;
            }
            if (!it) {
              it = (arg as AsyncIterable<unknown>)[Symbol.asyncIterator]();
              iterators.set(ref, it);
            }
            item = await it.next();
          } catch (e) {
            throw new Failure(e, recoverable ? USER_ERROR : FATAL);
          }
          if (!item || typeof item !== "object") {
            throw new TypeError("Invalid iterator result");
          }
          if (item.done) {
            iterators.delete(ref);
            throw new Failure(undefined, END);
          }
          value = item.value;
        } else {
          const msg = fromBinary(method.output, data, {
            recursionLimit: 3 * rules.maxDepth + 2,
          }) as unknown as { output: { case: string; value: unknown } };
          if (!msg.output.case) {
            throw new Error("Missing stream output");
          }
          if (!output || msg.output.case !== "output" + outputs.indexOf(output)) {
            throw new Error("Unexpected callback target");
          }
          const args = output.decode(msg.output.value);
          try {
            value = yieldItem ? await yieldItem(args[0]) : await callback(...args);
          } catch (e) {
            throw new Failure(e, recoverable ? USER_ERROR : FATAL);
          }
        }
        targetSignal.throwIfAborted();
        if (!codecs.length) {
          return;
        }
        if (codecs.length > 1 && (!Array.isArray(value) || value.length !== codecs.length)) {
          throw new TypeError("Invalid callback result tuple");
        }
        const init: Record<string, unknown> = {};
        for (const [j, c] of codecs.entries()) {
          init["field" + j] = c.encode(
            codecs.length === 1 ? value : (value as unknown[])[j],
            new Path(rules.maxDepth, input ? "iterator item" : "callback result"),
          );
        }
        if (!reply) {
          throw new Error("Missing reverse operation schema");
        }
        return toBinary(reply, create(reply, init));
      };
      const id = router.register(
        { run, refresh, abort, timeout: scope.timeout, signal: targetSignal },
        !!owner,
      );
      ids[i] = BigInt(id);
      const drop = () => {
        router.remove(id);
        for (const it of iterators.values()) {
          void Promise.resolve()
            .then(() => it.return?.())
            .catch(() => {});
        }
        iterators.clear();
      };
      if (owner) {
        const worker = scope.worker;
        const ended = () => {
          drop();
          owner.close(worker.reason);
        };
        targetSignal.addEventListener("abort", ended, { once: true });
        registrations.push(() => {
          targetSignal.removeEventListener("abort", ended);
          registration?.abort();
          drop();
        });
      } else {
        cleanup.push(drop);
      }
    }
    return { ids, release };
  } catch (e) {
    release(false);
    throw e;
  }
}
