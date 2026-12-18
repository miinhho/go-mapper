# Go workers

The first time you call an imported Go function, Node starts a local Go
process called a worker. Go runs the package initializers before handling
that call. Later calls reuse the worker, so a cache or connection pool in a
package variable stays available. Calls can run concurrently. Protect
shared data just as you would in a Go server.

If the worker exits, active and queued calls fail. The next call starts a
new process with fresh package state. Values already returned to JavaScript
remain usable. Store anything that must survive a restart outside the worker.

Go writes to the same stdout and stderr as Node. Reads from `os.Stdin`
return EOF, even in `init()`. Pass input as a function argument instead.

## Worker configuration

In development, both `go-content-mapper/register` and Vite SSR use a
separate worker for each Go package you import. In a [production build](deployment.md),
the packages share one worker by default. This can change the results of
calls that use a common Go dependency.

Suppose `src/api` and `src/jobs` both call `Next()` from a Go package that
increments a counter starting at zero. Call `api.Next()`, `jobs.Next()` and
`api.Next()` in that order, awaiting each result:

- In development you get `1, 1, 2`. Each worker has its own counter.
- In production you get `1, 2, 3`. Both packages use the same counter.

Keep the production default if the packages should share state. To give
jobs their own counter and let the jobs worker restart without interrupting
API calls, add this field to your application's `package.json` and rebuild:

```json
{
  "go-content-mapper": {
    "isolate": ["./src/jobs"]
  }
}
```

Now production also returns `1, 1, 2`. Isolation also helps when two
packages require incompatible Go workspaces. It applies to calls from
JavaScript: if `api` imports `jobs` in Go, that Go code still runs inside
the API worker. Each extra worker has its own startup cost and memory use.

## Leave room for short calls

Each worker has 32 call slots by default. An open [result iterator](types.md#iterating-over-go-results)
uses a slot from the first read until it finishes or you close it. With
24 active subscriptions, eight slots remain for other calls. If you fill
all 32, even a quick lookup has to wait. Limit simultaneous subscriptions,
isolate the package serving them, or adjust [concurrency](configuration.md).

The queue is bounded. A full backlog rejects new calls with `GM_BUSY`.
A [JavaScript callback](types.md#reporting-progress) that calls back into
the same worker gets `GM_BUSY` immediately if all slots are in use.
For example, with `concurrency: 1`, the Go function waiting for the
callback already holds the only slot. Pass the needed data to the callback
or make the second call after the first one returns.

Callbacks and [input iterator reads](types.md#streaming-input-into-go)
share a separate allowance of four times the worker's concurrency. Each
pending operation counts until it finishes or is canceled. Limit the
number of goroutines calling JavaScript at once to avoid `callback limit reached`.

## Call deadlines

The call timeout starts once the worker is ready. It includes time queued
for a slot, but not the time to build or start the worker. Use `withOptions`
to give one request a shorter deadline or pass its `AbortSignal`. A leading
`context.Context` lets Go stop work when the caller stops waiting. The
mapper supplies it, so it doesn't appear in the TypeScript argument list.

Try a request that waits for an update. In the [starter project](getting-started.md),
add `src/updates.go` alongside `src/main.go`:

```go
package greeting

import "context"

var updates = make(chan string)

func NextUpdate(ctx context.Context) (string, error) {
    select {
    case update := <-updates:
        return update, nil
    case <-ctx.Done():
        return "", ctx.Err()
    }
}

func Publish(ctx context.Context, update string) error {
    select {
    case updates <- update:
        return nil
    case <-ctx.Done():
        return ctx.Err()
    }
}
```

Save this as `src/updates.ts`. The first two calls need two slots: the
receiver waits for the sender, so start both before awaiting the result.
Then try waiting without a publisher and canceling a wait yourself.

```ts
import { withOptions } from "go-content-mapper";
import { NextUpdate, Publish } from "./updates.go";

const [update] = await Promise.all([NextUpdate(), Publish("ready")]);
console.log(update);

async function waitForUpdate(signal?: AbortSignal) {
  const next = withOptions(NextUpdate, { signal, timeout: { call: 500 } });
  try {
    console.log(await next());
  } catch (error) {
    if (!(error instanceof DOMException)) {
      throw error;
    }
    console.log(error.name);
  }
}

await waitForUpdate();
const controller = new AbortController();
const pending = waitForUpdate(controller.signal);
setTimeout(() => controller.abort(), 50);
await pending;
```

```sh
node --import go-content-mapper/register src/updates.ts
```

With the default worker settings, you should see `ready`, `TimeoutError`
and `AbortError` on separate lines. In a request handler, pass
`request.signal` instead of creating a controller if your server signals
client disconnects that way.

An already aborted signal prevents execution. Aborting a queued call
removes it from the queue. For an active call the promise rejects with the
signal's reason, and the mapper cancels the Go context and ignores late
results. Pass the context to blocking operations and check `ctx.Done()` in
long loops. JavaScript callbacks and input producers need to observe the
signal themselves to interrupt their own work.

A timeout doesn't restart the worker or undo work. A Go function that
ignores cancellation can still commit a write. The mapper never retries a
call automatically. Check whether a write took effect before retrying it.
If too many unfinished calls accumulate, the worker can reject new calls
with `Go worker busy`. Reduce incoming work while it catches up.

### Time between stream events

Calls with iterators or callbacks use `timeout.stream` **instead of**
`timeout.call`. The [stream timeout](configuration.md) limits how long the
call can go without progress. It starts with the request and resets when
an item, read or ordinary callback starts or finishes. Each pending operation
also has its own deadline, so other callbacks can't keep a stalled read alive.

Pauses between reads count too. If a stream times out, the pending or next
read rejects with `TimeoutError`. For a feed that can stay quiet indefinitely,
set `timeout: { stream: false }` in `withOptions` and pass an `AbortSignal`
so you can cancel even while waiting for the next item. `break` closes a
`for await` loop when you're processing an item, but the loop body won't
run while the feed is silent.

[Listener callbacks](types.md#listening-after-registration-returns) have
their own deadlines. They don't extend the time allowed for registration.
Once registration returns, silence between events doesn't trigger a timeout.
Call `listener.close()` to stop listening.

## Linux shared memory

If the first call fails with `GM_SHM_FULL`, run `df -h /dev/shm` inside
the container. Before starting a worker, Node checks for at least 4 MiB
free at the default concurrency of 32, or 50.5 MiB at 128. Lower the
concurrency or increase the container's shared memory if the worker can't
start.

Check again under load. All workers in the container share that space. Docker
[defaults to 64 MiB](https://docs.docker.com/engine/containers/run/#runtime-constraints-on-resources).
Four simultaneous calls that each send and receive 8 MiB can fill that
space before accounting for metadata or other processes.

Reduce concurrency or the size of each request and reply, or increase the
limit with `docker run --shm-size=256m` or `shm_size: 256m` on the Compose
service. Measure again under load. Exhausting shared memory can terminate
a process.

If a call fails with `GM_SHM_FULL`, check `error.stage` before retrying.
At `"ipc.open"`, Go ran the package initializers but never called your
function. A new worker will run those initializers again. Otherwise, Go
may have completed the operation and run out of space for the reply.
For other startup failures, see [Troubleshooting](troubleshooting.md).
