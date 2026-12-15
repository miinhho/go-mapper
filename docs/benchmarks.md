# Measuring Go calls

To measure what a Node caller experiences, start with the `integration`
suite. [Set up the development environment](../CONTRIBUTING.md) and run
this command from the repository root.

```sh
bazel run -c opt //:bench -- integration
```

The runner prints a table and the path to a JSON report. Keep the report
to [compare revisions](#compare-runs). Times ending in `.ns` are in nanoseconds.

## Diagnose a slow call

If only the first call is slow, separate the cost of building the worker,
starting it and handling a request.

- `dev.build.ns` measures the cost of compiling a worker in development.
  A prebuilt deployment moves this work (`prebuilt.build.ns`) to build time.
- `worker.ready.ns` measures startup across repeated launches of the
  same prebuilt executable. It excludes compilation.
- `prebuilt.firstCall.ns` measures one `Add` call after the worker is ready.
  Compare it with `prebuilt.add.ns` for repeated calls after warmup.

Each report contains just one sample for each build and one for
`prebuilt.firstCall.ns`. Repeat the suite before comparing those timings.

For slower calls under load, compare `add.ns` with `addConcurrent8.ns`
under the same `dev.` or `prebuilt.` prefix. The latter measures individual
calls in a batch of eight. `batch8.callsPerSecond` measures the throughput
of the whole batch. For idle workers, compare `prebuilt.addAfterIdle.ns`
with `prebuilt.add.ns`. The former excludes the wait between requests.

If larger inputs are slow, compare `prebuilt.add.ns` with
`prebuilt.bytes64KiB.ns` (a 64 KiB byte slice), `prebuilt.int32x1024.ns`
(1,024 integers) or `prebuilt.nested.ns` (32 rows including nulls).
Each measurement includes the return trip to Node.

## Choose a suite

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
lower throughput for `callsPerSecond`. The `baseline` column gives the
earlier run's median. Check p95 in both original runs to see whether the
slowest requests got worse even as the median improved. The runner
shows p99 only for selected request latencies with at least 100 samples.

### Compare Go-only changes

Use `bench-pair` to alternate between two Go implementations on the same
host. If the TypeScript client, native code, benchmark sources, schema,
`MODULE.bazel` or `pnpm-lock.yaml` also changed, use the
[separate runs](#compare-runs) above instead.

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

Keep the checkout clean for the comparison. If the snapshots do not
match the current workload or environment, the runner stops. Recreate
both snapshots under the same conditions.

## Locate IPC costs

On Linux, first run the workload without tracing, then collect a trace.

```sh
bazel run -c opt //:bench -- ipc
bazel run -c opt --config=ipc-trace //:bench -- ipc-trace
```

Use `ipc` to compare round trips to Go and C++ workers. Both receive
the same four-byte requests from Node. A gap between them can help you
decide where to investigate, but includes differences in handler work
and scheduling. For larger payloads, use `integration` instead.

Use `ipc-trace` to see where the time goes. Start with `request` and
`response` for transport and `handler` for time in the worker. The Go
substeps and `sendSync` overlap other stages. Adding them to `total`
would count some time twice.

After a change, repeat `ipc` without tracing
to check the total, then run `integration` to see what changed for callers.
