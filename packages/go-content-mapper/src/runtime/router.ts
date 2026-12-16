import { AsyncLocalStorage } from "node:async_hooks";
import type { NativeClient } from "../platform/binding.js";
import {
  decodeOperation,
  encodeReply,
  isListener,
  targetID,
  Status,
  replyHeaderSize,
  type Operation,
  type Reply,
} from "./protocol.js";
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
  run: (operation: Operation) => Promise<Uint8Array | undefined>;
  abort: (error: unknown) => void;
  timeout: number | false;
  signal: AbortSignal;
};
const sessions = new WeakMap<NativeClient, Router>();

export class Failure {
  static end() {
    return new Failure(undefined, Status.End);
  }
  static rejected(error: unknown, recoverable: boolean) {
    return new Failure(error, recoverable ? Status.UserError : Status.FatalError);
  }
  private constructor(
    readonly error: unknown,
    readonly status: Status,
  ) {}
}

class Router {
  private next = 0;
  private listeners = 0;
  private targets = new Map<number, Target>();
  private replies: Reply[] = [];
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
    const id = targetID(++this.next, keep);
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
    if (this.targets.delete(id) && isListener(id) && --this.listeners === 0 && !this.worker.aborted) {
      this.native.keepAlive(false);
    }
  }
  private flush() {
    while (this.replies.length) {
      const reply = this.replies[0];
      const target = this.targets.get(reply.target);
      // An abandoned call no longer has a Go waiter. Detached listeners
      // still need a terminal reply, even if close() won the race.
      if (!target && !isListener(reply.target)) {
        this.replies.shift();
        continue;
      }
      if (!target && reply.status !== Status.FatalError) {
        this.replies[0] = encodeReply(reply, Status.FatalError);
        continue;
      }
      let sent = false;
      try {
        sent = this.native.publish(reply.frame);
      } catch (error) {
        if (reply.frame.length <= replyHeaderSize) {
          throw error;
        }
        // A large reply can exceed the available shared memory. A terminal
        // header still lets Go release its wait without affecting other calls.
        this.replies[0] = encodeReply(reply, Status.FatalError);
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
        void this.dispatch(decodeOperation(frame)).catch((error) => this.fail(error));
      }
    } catch (error) {
      this.fail(error);
    }
  }
  private async dispatch(operation: Operation) {
    const target = this.targets.get(operation.target);
    let status: Status = Status.OK,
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
      const result = Promise.resolve().then(() => current.run(context, target.run, operation));
      data = await Promise.race([result, timeout.promise]);
    } catch (reason) {
      const err = reason instanceof Failure ? reason.error : reason;
      status = reason instanceof Failure ? reason.status : Status.FatalError;
      if (status !== Status.End) {
        try {
          data = Buffer.from(err instanceof Error ? err.message : String(err));
        } catch {
          data = Buffer.from("Callback failed");
        }
      }
      if (status === Status.FatalError && !target?.signal.aborted) {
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
    if (this.failed || this.worker.aborted || (target?.signal.aborted && !isListener(operation.target))) {
      return;
    }
    this.replies.push(encodeReply(operation, status, data));
    if (!this.retry) {
      this.flush();
    }
  }
}
