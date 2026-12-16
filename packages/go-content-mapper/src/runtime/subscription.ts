export interface Observer {
  signal: AbortSignal;
  yieldItem(item: unknown): Promise<void>;
}

type Run = (observer: Observer) => Promise<unknown>;

// One read grants one item. return() can interrupt even a pending read,
// which an async generator queued behind a blocked await cannot do.
export function subscription(run: Run): AsyncIterableIterator<unknown> {
  const controller = new AbortController();
  const done = { done: true, value: undefined } as const;
  let read: PromiseWithResolvers<IteratorResult<unknown>> | undefined;
  let resume: (() => void) | undefined;
  let running: Promise<void> | undefined;
  let closed = false;
  let failure: { error: unknown } | undefined;

  function yieldItem(value: unknown) {
    if (!read) {
      throw new Error("A Go iterator yielded without a pending read");
    }
    const demand = Promise.withResolvers<void>();
    resume = demand.resolve;
    read.resolve({ done: false, value });
    read = undefined;
    return demand.promise;
  }

  function finish() {
    closed = true;
    resume?.();
    resume = undefined;
    read?.resolve(done);
    read = undefined;
  }

  function fail(error: unknown) {
    if (!closed) {
      if (read) {
        read.reject(error);
      } else {
        // The worker may exit or the consumer may time out between reads.
        failure = { error };
      }
      finish();
    }
  }

  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (failure) {
        const { error } = failure;
        failure = undefined;
        throw error;
      }
      if (closed) {
        return done;
      }
      if (read) {
        throw new Error("A Go stream read is already pending");
      }
      read = Promise.withResolvers<IteratorResult<unknown>>();
      if (!running) {
        running = run({ signal: controller.signal, yieldItem }).then(finish, fail);
      } else {
        resume?.();
        resume = undefined;
      }
      return read.promise;
    },
    async return() {
      finish();
      failure = undefined;
      controller.abort();
      await running;
      return done;
    },
  };
}
