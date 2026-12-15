# Measuring Go calls

Start with `integration` to see where a Node application spends time when
it calls Go. From a [built checkout](../CONTRIBUTING.md), run one suite
at a time with an optimized build.

```sh
bazel run -c opt //:bench -- integration
```

If only the first call is slow, separate the cost of building the worker,
starting it and handling a request.

- `dev.build.ns` measures the cost of compiling a worker in development.
  A prebuilt deployment moves this work (`prebuilt.build.ns`) to build time.
- `worker.ready.ns` measures startup across repeated launches of the
  same prebuilt executable. It excludes compilation.
- `prebuilt.firstCall.ns` measures one `Add` call after the worker is ready.
  Compare it with `prebuilt.add.ns` for repeated calls after warmup.

For slower calls under load, compare `add.ns` with `addConcurrent8.ns`
under the same `dev.` or `prebuilt.` prefix. The latter measures individual
calls in a batch of eight. `batch8.callsPerSecond` measures the throughput
of the whole batch. For idle workers, compare `prebuilt.addAfterIdle.ns`
with `prebuilt.add.ns`. The former excludes the wait between requests.

Replace `integration` in the command with the suite that fits your question.

| Suite         | What it measures                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `integration` | Startup, calls with different payloads, concurrent calls, idle wakeups and client stages            |
| `go`          | Go functions, bindings, codecs and Protobuf operations                                              |
| `ts`          | TypeScript conversion, validation and file checks                                                   |
| `scheduling`  | A predecoded Go call with different dispatcher scheduling choices                                   |
| `groups`      | Shared and isolated workers, including process count, startup, deployment size and Linux memory use |
| `ipc`         | Node calls to C++ and Go workers with identical serialized inputs                                   |
| `ipc-trace`   | Time spent in each stage of the same serial IPC workload                                            |

With no argument, the runner selects `all`, which runs `go`, `scheduling`,
`ts`, `integration` and `groups`. Run the IPC suites separately.

## Compare runs

Run the same suite on both revisions on the same host. Keep the JSON files
whose paths the runner prints under `.go-mapper/bench/`. Check the recorded
revision for a `-dirty` suffix before attributing results to a commit.
For repeated measurements, alternate which revision you run first.

```sh
bazel run -c opt //:bench -- compare before.json after.json
```

Replace the filenames with the paths from the two runs, baseline first.
The runner checks that report versions, environments, parameters,
metric names and sample counts match.

`delta` is the percentage change in the median (p50). A negative delta
means less time for a latency metric ending in `.ns` (nanoseconds), but
lower throughput for `callsPerSecond`. Check p95 and allocation counts
as well. A faster median can hide slower requests in the tail. The runner
shows p99 only for selected request latencies with at least 100 samples.

### Compare Go-only changes

Run this command on each clean revision in the same checkout.

```sh
bazel run -c opt //:bench-pair -- snapshot
```

Each snapshot saves a Go benchmark binary and a prebuilt worker. Use
the two full commit IDs printed by the snapshot commands in place of
`<before-id>` and `<after-id>`.

```sh
bazel run -c opt //:bench-pair -- compare <before-id> <after-id>
```

The runner alternates the order of the two revisions. It requires
a clean checkout and checks both snapshots against the current benchmark
sources, TypeScript client, native code, `MODULE.bazel`, `pnpm-lock.yaml`,
schema and environment.

## Locate IPC costs

On Linux, first run the workload without tracing, then collect a trace.

```sh
bazel run -c opt //:bench -- ipc
bazel run -c opt --config=ipc-trace //:bench -- ipc-trace
```

The same Node client sends identical serialized requests to separate Go
and C++ workers. Both paths include iceoryx2, deadlines, scheduling and
the return to JavaScript. The C++ worker bypasses the Go runtime. It
echoes the request bytes for `EchoBytes` and checks the four request
bytes for `Add` before returning the same two bytes as Go.

Both requests are four bytes long. To investigate larger payloads,
compare `prebuilt.bytes64KiB.ns` in `integration` with the cost of
encoding the same amount of data in `ts.bytes64KiB.encode.ns` from `ts`.

The trace matches serial calls by order using Linux monotonic timestamps.
`request` and `response` include publication, notification and receipt.
`handler` spans request receipt to response publication. Go substeps and
`sendSync` overlap these stages, so adding them to `total` would count
some time twice. The runner discards the final call that flushes native
samples.

Use the trace to choose what to optimize. Repeat `ipc` without tracing
to check the total, then run `integration` to see what changed for callers.
