# Worker lifecycle

The first call to an imported Go function starts a local process called a
worker. Go runs the package initializers before it handles the call. Later
calls reuse the worker and its package variables. Keep any state you
need to survive a restart outside the worker.

If the worker exits, the next call starts a new process with fresh package
state. You can still use results from earlier calls in JavaScript.

If your Go code normally reads input from stdin, pass that input as a
function argument instead. Reads from `os.Stdin` return EOF, even in
`init()`. Output from Go goes to the same stdout and stderr as Node.

## Worker configuration

In development, `go-content-mapper/register` starts a separate worker for
each Go package you import from TypeScript. Production builds use one
worker by default. This can change how packages share state. For example,
if two packages use a counter from a common Go dependency, they increment
separate counters in development and the same counter in production.

### Choose which packages share a worker

Keep the default when packages should share state. Isolate a package if
it needs to restart independently or uses an incompatible Go workspace.
In your application's `package.json`, list the package directory relative
to that file. This example isolates `src/jobs` and shows the default
timeouts in milliseconds.

```json
{
  "go-content-mapper": {
    "concurrency": 32,
    "isolate": ["./src/jobs"],
    "timeout": { "startup": 10000, "call": 10000, "shutdown": 4000 }
  }
}
```

### Choosing worker concurrency

Set `go-content-mapper.concurrency` to an integer from 1 to 128, or override
it at launch with `GO_MAPPER_CONCURRENCY`. The default is 32 per worker.
Each active call or open result stream uses one slot. Extra calls queue
until a slot is free. A callback that calls back into the same worker
when all slots are busy gets `GM_BUSY` immediately.

Leave room for short calls when sizing long-lived subscriptions. For
example, 24 open streams leave eight slots at the default. Callbacks
and input reads share a separate allowance of four times the concurrency.
A pending read or callback holds one of these places until it finishes
or is canceled. Limit how many goroutines invoke callbacks at once.

Higher limits increase [shared memory use](#linux-shared-memory) even
before sending large values. In a Linux run, a worker used about 4 MiB
at startup with 32 slots, 13 MiB with 64, and 50 MiB with 128. Measure
your workload before increasing the limit, especially in containers
with several workers.

### Apply configuration changes

- During development, restart Node after changing the settings. The mapper
  looks for the nearest `package.json` starting in the Node entry file's
  directory, or the working directory if there is no entry file.
  Packages already run separately, but every directory listed in
  `isolate` must exist even during development.
- For production, [rebuild the app](node.md#build-for-production) after
  changing these settings. The build looks for the nearest `package.json`
  starting in the tsconfig directory. With esbuild and no explicit
  tsconfig, the search starts in esbuild's working directory.

To change a timeout without rebuilding, set the corresponding environment
variable before starting Node. For example,
set `GO_MAPPER_CALL_TIMEOUT_MS=30000` for a 30-second call timeout.
Use integers from 1 to 2147483647 milliseconds.

| Limit                             | Environment variable            | Default |
| --------------------------------- | ------------------------------- | ------- |
| Wait for a worker to become ready | `GO_MAPPER_STARTUP_TIMEOUT_MS`  | 10 s    |
| Wait for a call to return         | `GO_MAPPER_CALL_TIMEOUT_MS`     | 10 s    |
| Wait for stream progress          | `GO_MAPPER_STREAM_TIMEOUT_MS`   | call    |
| Allow a worker to shut down       | `GO_MAPPER_SHUTDOWN_TIMEOUT_MS` | 4 s     |

The startup timeout includes time spent running Go package initializers.
If the worker starts but a request times out, check the
[call deadline](#call-deadlines) instead.
During shutdown, Node sends SIGTERM halfway through the grace period
and SIGKILL at the end if the worker is still running.

## If the worker fails to start

All calls waiting for the worker reject with the same error. The next call
tries to start a new worker. If startup times out, check whether a package
initializer is waiting for a file, a network connection or another resource.

If you see `Incompatible Go worker protocol`, rebuild the application with
the installed version of `go-content-mapper` and redeploy the worker and
bindings together. Retrying the same build will fail again.

If the error includes a code, use `error.code` to narrow down the cause.

- `GM_BINDINGS` means Go could not load the generated bindings. Rebuild the
  application and [deploy the worker and bindings together](node.md#build-for-production).
- `GM_IPC_OPEN` means Go could not connect to Node. Check the worker's
  stderr and whether the account running Node can access shared memory.
- `GM_SHM_FULL` means there was too little shared memory to start the
  worker. [Check the available space](#linux-shared-memory) before retrying.

## Linux shared memory

All workers in a container share the available space on `/dev/shm`. Docker
[defaults to 64 MiB](https://docs.docker.com/engine/containers/run/#runtime-constraints-on-resources).
Check `df -h /dev/shm` inside the container during a representative burst.
Allow room for requests and replies at the same time. For example, four
concurrent calls that each send and receive 8 MiB can fill 64 MiB before
accounting for metadata or other processes.

If space runs low, reduce the number of concurrent calls or the size of
each request and reply. To increase the limit, use `--shm-size=256m` with
`docker run` or set `shm_size: 256m` on the Compose service. Measure again
under load. Exhausting shared memory can terminate a process.

Before retrying a call that failed with `GM_SHM_FULL`, check `error.stage`.
If it is `"ipc.open"`, Go ran the package initializers but never called
your function. A new worker will run those initializers again.
Otherwise, Go may have completed the operation and run out of space for
the reply. Check whether the operation took effect before retrying it.

## Call deadlines

The call timeout excludes time spent building and starting the worker.
It includes time queued for a slot. Use `withOptions` to set a deadline
or cancel one invocation without changing the Go signature.

```ts
import { withOptions } from "go-content-mapper";
import { Import } from "./rows.go";

const controller = new AbortController();
const run = withOptions(Import, {
  signal: controller.signal,
  timeout: { call: 30000, stream: 5000 },
});
const pending = run(rows);
// A cancel button can call controller.abort() while the import runs.
await pending;
```

Ordinary calls use `call`. Calls with callbacks or iterators use `stream`,
which inherits `call` by default. The stream deadline starts with the
request and restarts on each item or callback and its completion.
Each outstanding callback or read also has its own deadline, so progress
elsewhere cannot keep it waiting forever. Set `timeout.stream` to `false`
to allow indefinite waits, including pauses between reads.

An already aborted signal prevents execution. Aborting a queued call
removes it from the queue. For an active call, the promise or pending
read rejects with the signal's reason, and Go receives cancellation
through its context. The mapper ignores late results. JavaScript callbacks
and producers should check the same signal to interrupt their own work.

If the deadline expires, the promise rejects with an error named
`TimeoutError`. Other calls can keep using the same worker. The Go function
may still finish and apply side effects after the rejection. The mapper
never retries the call automatically. Check whether a change took effect
before retrying an operation that could apply it twice.

A leading `context.Context` lets a Go function observe cancellation.
Pass it to blocking operations and check `ctx.Done()` in long-running loops.
Calls that ignore cancellation can keep running after their callers have
timed out. If too many accumulate, the worker can reject new calls with
`Go worker busy`. Limit concurrent requests while the worker catches up.
