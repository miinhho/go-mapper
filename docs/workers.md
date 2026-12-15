# Worker lifecycle

Each worker is a local Go process. Its package variables live for the
lifetime of that process. JavaScript keeps its own copy of each result,
so you can keep using returned values after the worker exits.

## Worker configuration

Development with `go-content-mapper/register` starts one worker per Go
package. Production builds group packages into a single worker by default.
The first call starts the worker and runs its package initializers.
Workers inherit stdout and stderr from Node. Reading stdin returns EOF,
so pass input to Go functions as arguments.

For example, if two packages import the same Go counter, each gets its own
counter during development. In a shared production worker they increment
the same counter. If the worker exits, the next call starts a new process
and both packages lose their in-memory state.

Keep the default when packages should share state. Isolate a package if
it needs to restart independently or uses an incompatible Go workspace.
In your application's `package.json`, list the package directory relative
to that file. This example isolates `src/jobs` and shows the default
timeouts in milliseconds.

```json
{
  "go-content-mapper": {
    "isolate": ["./src/jobs"],
    "timeout": { "startup": 10000, "call": 10000, "shutdown": 4000 }
  }
}
```

Rebuild after changing these settings. The build looks for the nearest
`package.json` starting in the tsconfig directory (esbuild uses its working
directory when no tsconfig is specified).

To change a timeout without rebuilding, set the corresponding environment
variable before starting Node. Use integers from 1 to 2147483647 milliseconds.

| Limit                             | Environment variable            | Default |
| --------------------------------- | ------------------------------- | ------- |
| Wait for a worker to become ready | `GO_MAPPER_STARTUP_TIMEOUT_MS`  | 10 s    |
| Wait for a call to return         | `GO_MAPPER_CALL_TIMEOUT_MS`     | 10 s    |
| Allow a worker to shut down       | `GO_MAPPER_SHUTDOWN_TIMEOUT_MS` | 4 s     |

The startup timeout includes the time Go spends running package initializers.
If the worker fails to start, all calls waiting for it reject. The next call
tries to start a new worker.

If Go cannot open the IPC service, the error has `stage === "ipc.open"`.
Check shared memory for `GM_SHM_FULL` and service permissions for
`GM_IPC_OPEN`. If you see `GM_BINDINGS` at the `bindings` stage, rebuild
the worker assets.

Shutdown sends SIGTERM halfway through the grace period and SIGKILL at its end
if the worker is still alive.

## Linux shared memory

All workers in a container share the available space on `/dev/shm`. Docker
[defaults to 64 MiB](https://docs.docker.com/engine/containers/run/#runtime-constraints-on-resources).
Check `df -h /dev/shm` inside the container during a representative burst.
Count both encoded requests and replies across concurrent calls and workers.
Allow room for metadata, other applications and buffers retained for reuse.
For example, four workers each echoing 8 MiB used about 68 MiB in a test.
Try `docker run --shm-size=256m …` or `shm_size: 256m` on the Compose service
and measure again with your workload.

If a request or reply cannot be backed, the call can reject with
`error.code === "GM_SHM_FULL"`. Reduce concurrency or payload sizes, or
increase shared memory. A reply can fail after Go has performed side effects.
Check the result before retrying. Small calls may still work on the same worker.

Under pressure the Linux capacity check accounts for pages already resident in
the borrowed buffer. On Linux 5.14 and newer, builds with
`MADV_POPULATE_WRITE` also fault in writable payload pages before encoding.
Mapper processes sharing a mount coordinate this check and page population
with an advisory lock on the `/dev/shm` directory. The lock is released before
encoding. Calls fitting on the existing header page bypass it.
The checks cannot reserve the mount against other processes. Exhaustion during
service creation or header allocation and container memory limits can still
terminate a process.

## Call deadlines

Each call has its own deadline. Building the worker and waiting for startup
do not consume it.

If the deadline expires, the promise rejects with an error named
`TimeoutError`. Other calls can keep using the same worker. The Go function
may still finish and apply side effects after the rejection. The mapper
never retries the call automatically. Check whether a change took effect
before retrying an operation that could apply it twice.

A leading `context.Context` lets a Go function observe cancellation.
Pass it to blocking operations and check `ctx.Done()` in long-running loops.
Calls that ignore cancellation can keep running after their callers have
timed out. If too many accumulate, the worker can reject new calls with
`Go worker busy`.

See [deployment](node.md#output-and-deployment) for the files to ship.
