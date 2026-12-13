# Worker lifecycle

Node and Go exchange Protobuf messages over iceoryx2 shared memory.
Node keeps its own copy of the reply. User code can retain decoded values
after a call completes. A failed call rejects its promise.

## Worker configuration

Production builds group Go packages into one worker per application.
The first call starts the worker and runs all its package initializers.
Packages share dependency state and restart together if the process exits.
Development with `go-content-mapper/register` starts workers per package.

To run a package in its own process, list its directory relative to
`package.json`. Use isolation for independent failure recovery or incompatible
Go workspaces. The following example isolates one package and shows the
default timeouts in milliseconds.

```json
{
  "go-content-mapper": {
    "isolate": ["./src/jobs"],
    "timeout": { "startup": 10000, "call": 10000, "shutdown": 4000 }
  }
}
```

The build reads the nearest package manifest above the tsconfig directory
(esbuild uses its working directory when no tsconfig is specified).
The build embeds the timeout defaults. At worker startup, override individual
values with `GO_MAPPER_STARTUP_TIMEOUT_MS`, `GO_MAPPER_CALL_TIMEOUT_MS` or
`GO_MAPPER_SHUTDOWN_TIMEOUT_MS`. Values must be integers from 1 to 2147483647.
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

By default the worker has 10 seconds to report that it is ready. Each call
then has its own 10-second response deadline. Building the worker and waiting for
startup do not consume that deadline.

If the deadline expires, the promise rejects with an error named
`TimeoutError`. Other calls can keep using the same worker. The Go function
may still finish and apply side effects after the rejection. The mapper
never retries the call automatically. Check whether a change took effect
before retrying an operation that could apply it twice.

A leading `context.Context` lets a Go function observe cancellation.
Pass it to blocking operations and stop work when it is canceled. The worker
can release the IPC request even if the function continues to run.

See [deployment](node.md#output-and-deployment) for the files to ship.
