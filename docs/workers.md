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
