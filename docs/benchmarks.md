# Measuring Go calls

To find out why a Node application waits for Go, start with `integration`
from a [built checkout](../CONTRIBUTING.md). Run one workload at a time
with an optimized build.

```sh
bazel run -c opt //:bench -- integration
```

Compare the first call with subsequent calls. If only the first call is
slow, compare development and prebuilt startup before optimizing the Go
function. If calls slow down as inputs grow, compare matching payload
sizes in the conversion and IPC suites.

| Suite         | What it measures                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `integration` | Development and prebuilt calls, startup, first use, payload sizes, eight simultaneous calls, idle wakeups and client stages |
| `go`          | Go functions, bindings, codecs and Protobuf operations                                                                      |
| `ts`          | TypeScript conversion, validation and file checks                                                                           |
| `scheduling`  | A predecoded Go call with different dispatcher scheduling choices                                                           |
| `groups`      | One shared worker vs isolated packages, including process count, startup, deployment size and memory                        |
| `ipc`         | Node calls to C++ and Go peers with identical serialized inputs                                                             |
| `ipc-trace`   | Instrumented stages of the same serial IPC workload                                                                         |

Replace `integration` with a suite name. With no argument, `all` runs
`go`, `scheduling`, `ts`, `integration` and `groups`. The IPC suites
run separately.

## Compare runs

Each run prints its JSON path under `.go-mapper/bench/`. Keep the raw files.
Check the revision and working tree status before attributing a change.
Alternate revision order on the same host. Inspect the p50, tail latency,
allocation counts and throughput together. A faster median can hide slower
large requests.

```sh
bazel run -c opt //:bench -- compare before.json after.json
```

Pass the paths printed by the runner. Comparison requires matching environments,
parameters, metrics and sample counts. Times ending in `.ns` are nanoseconds.
The eight-call throughput metric counts completed calls per second for each batch.

For Go-only changes, run `bazel run -c opt //:bench-pair -- snapshot` from
each clean revision in the same checkout. Use the full IDs it prints with
`bazel run -c opt //:bench-pair -- compare <before-id> <after-id>`.
The pair runner checks the benchmark sources, client, native code, module
manifest, lockfile, schema and environment before alternating the two binaries.

## Locate IPC costs

```sh
bazel run -c opt //:bench -- ipc
bazel run -c opt --config=ipc-trace //:bench -- ipc-trace
```

On Linux, `ipc` runs the same Node client against separate Go and C++ processes.
`EchoBytes` reflects the serialized bytes. For `Add`, the C++ peer verifies the
four request bytes and returns the same two bytes as Go. Both use the same
iceoryx2 service and deadline path. Use `ipc-trace` to locate delays, then
check totals again with `ipc` and public calls with `integration`.

The trace matches serial calls by order using Linux monotonic timestamps.
`request` and `response` include publication, notification and receive.
`handler` spans native request receipt to response publication.
Go substeps and synchronous Node send time overlap the path and must not
be added to the total. The last call flushes native samples and is discarded.

The C++ peer bypasses the Go runtime. Its results still include Node,
deadlines, scheduling and the return to JavaScript. Use uninstrumented runs
to verify any change suggested by a trace.
