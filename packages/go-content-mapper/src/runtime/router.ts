import { AsyncLocalStorage } from "node:async_hooks";
import type { NativeClient } from "../platform/binding.js";
import { options } from "./options.js";

// Async tasks may outlive a callback. Only nested calls made while the
// operation is active should fail immediately if the worker is saturated.
const current = new AsyncLocalStorage<{ native?: NativeClient }>();
export function isReentrant(native: NativeClient) {
  return current.getStore()?.native === native;
}

export function routerFor(native: NativeClient, worker: AbortSignal, stop: () => Promise<void>) {
  let router = sessions.get(native);
  if (!router) {
    router = new Router(native, worker, stop);
    sessions.set(native, router);
  }
  return router;
}

export type Target = {
  refresh?: () => void;
  run: (kind: number, ref: number, data: Buffer) => Promise<Uint8Array | undefined>;
  abort: (error: unknown) => void;
  timeout: number | false;
  signal: AbortSignal;
};
const sessions = new WeakMap<NativeClient, Router>();
// Bit 52 of the target ID selects a listener lifetime. Operation IDs use all 53 bits.
const retained = 2 ** 52;

const OK = 0,
  USER_ERROR = 1,
  END = 2,
  FATAL = 3;
export class Failure {
  static end() {
    return new Failure(undefined, END);
  }
  static rejected(error: unknown, recoverable: boolean) {
    return new Failure(error, recoverable ? USER_ERROR : FATAL);
  }
  private constructor(
    readonly error: unknown,
    readonly status: number,
  ) {}
}

class Router {
  private next = 0;
  private listeners = 0;
  private targets = new Map<number, Target>();
  private replies: { frame: Buffer; id: number }[] = [];
  private retry?: NodeJS.Timeout;
  private failed = false;
  // Native holds a weak reference while no listeners are registered.
  private readonly operationsReady = () => options.exit(() => this.pump());
  constructor(
    private native: NativeClient,
    private worker: AbortSignal,
    private stop: () => Promise<void>,
  ) {
    native.onOperation(this.operationsReady);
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
    if (this.failed) {
      throw new Error("Go operation channel has failed");
    }
    if (this.next >= retained - 1) {
      throw new Error("Callback ID exhausted");
    }
    const id = ++this.next + (keep ? retained : 0);
    if (keep) {
      if (!this.listeners) {
        this.native.keepAlive(true);
      }
      this.listeners++;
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
      const target = this.targets.get(reply.id);
      // An abandoned call no longer has a Go waiter. Detached listeners
      // still need a terminal reply, even if close() won the race.
      if (!target && reply.id < retained) {
        this.replies.shift();
        continue;
      }
      if (!target && reply.frame[7] !== FATAL) {
        reply.frame = Buffer.from(reply.frame.subarray(0, 8));
        reply.frame[7] = FATAL;
      }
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
        if (target && !target.signal.aborted) {
          target.abort(error);
        }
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
    if (this.failed || this.worker.aborted) {
      return;
    }
    this.failed = true;
    clearTimeout(this.retry);
    // A broken reply channel strands detached Go callbacks until the worker exits.
    void this.stop().catch((e) => process.emitWarning(e));
    this.replies = [];
    for (const target of this.targets.values()) {
      target.abort(error);
    }
    this.targets.clear();
  }
  private pump() {
    if (this.failed || this.worker.aborted) {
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
    const context: { native?: NativeClient } = { native: this.native };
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
      target.refresh?.();
      const result = Promise.resolve().then(() =>
        current.run(context, target.run, kind, ref, frame.subarray(24)),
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
      context.native = undefined;
      clearTimeout(timer);
      if (target && !target.signal.aborted) {
        target.refresh?.();
      }
      target?.signal.removeEventListener("abort", cancel);
    }
    if (this.failed || this.worker.aborted || (target?.signal.aborted && id < retained)) {
      return;
    }
    header[7] = status;
    this.replies.push({ frame: data ? Buffer.concat([header, data]) : header, id });
    if (!this.retry) {
      this.flush();
    }
  }
}
