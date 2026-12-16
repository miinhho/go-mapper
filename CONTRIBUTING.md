# Contributing to Go Content Mapper

Run commands from the repository root. Choose [Docker Compose](#develop-with-docker-compose)
to use the project's Linux toolchain, or [set up Linux locally](#build-from-a-linux-checkout).
If your environment is ready, [choose a check for your change](#check-your-changes).

## Develop with Docker Compose

The development image targets Linux amd64 and includes Go, Node.js, pnpm
and Bazelisk. Use Docker with Linux containers. Only start the service
from a trusted checkout because it can control the host Docker daemon
through `/var/run/docker.sock`.

```sh
docker compose up -d --build development
docker compose exec development bash
```

Inside the service, run `pnpm install --frozen-lockfile` for editor tooling
and formatting. You can run the [Bazel checks](#check-your-changes) directly.
When you're done, exit the shell and run `docker compose down` on the host.
Compose keeps dependencies and caches in named volumes between runs.

To run just the deployment test from the host, use
`docker compose run --rm development bazel test -c opt //:containers-deployment`.
Building the image needs network access for npm and Docker. Testcontainers
runs the installed app offline as an unprivileged user with a read-only
root filesystem, without mounting the checkout or the Docker socket.

## Build from a Linux checkout

For the full test suite, use Linux x64 with glibc. Install Git, a C/C++
toolchain, Go 1.27 with cgo, Node.js 24.13.1 or later, npm and Bazelisk.
Run Bazelisk as `bazel` so it picks up the version in `.bazelversion`.
Use the pnpm version in `package.json` for linting and editor tooling.

The Linux x64 addon and IPC library target glibc 2.28 through
hermetic-llvm. Go builds the worker with your local C toolchain.
If you plan to run it on several Linux versions, build it on the oldest
one you support.

```sh
pnpm install --frozen-lockfile
export GOROOT="$(go env GOROOT)"
bazel build //packages/go-content-mapper:pkg
```

To try the local build in another project, run
`realpath bazel-bin/packages/go-content-mapper/pkg` in this checkout.
In the other project, run `npm install --install-links /absolute/path/to/pkg`
with the path you just printed. This replaces the
`npm install go-content-mapper` step in the [Node setup guide](docs/node.md).

## Check your changes

Start with the smallest check that exercises your change. For example, if
you change a Go type mapping, run `//:types` to check the TypeScript type
and `//:e2e` to check the value that reaches Node.

| What to check                                                    | Command                                         |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| TypeScript implementation and unit tests                         | `bazel test //:check //:unit`                   |
| Types inferred from Go signatures                                | `bazel test //:types`                           |
| Go worker dispatch                                               | `bazel test //internal/worker:worker_test`      |
| All internal Go packages and native IPC                          | `bazel test //internal/... //native/tests:unit` |
| Importing, building and calling Go from Node                     | `bazel test -c opt //:e2e`                      |
| [Container tests](#run-container-tests) with Docker on Linux x64 | `bazel test -c opt //:containers`               |
| Installing the packed mapper and calling Go outside the checkout | `bazel test -c opt //tools/release:verify`      |

For changes to shared state, also run the Go race detector.

```sh
bazel test --@rules_go//go/config:race //internal/binding:binding_test //internal/codec:codec_test //internal/worker:worker_test
```

## Format and lint

Pass the paths of changed files to `pnpm exec oxfmt --write` or, for Go
files, `gofmt -w`.
Install the [golangci-lint version used in CI](.github/workflows/ci.yml).
Run the checks from the repository root so cgo can find the native headers.

```sh
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
pnpm exec oxlint --type-aware -c .oxlintrc.typed.json --deny-warnings packages/go-content-mapper/src
export CGO_CPPFLAGS="-I$PWD/native/include"
golangci-lint run
go run github.com/fe3dback/go-arch-lint@v1.19.3 check
```

## Check a release candidate

To test an unpublished version locally, run
`bazel build -c opt //tools/release:packages`. Install both archives from
`bazel-bin/tools/release/` in a separate project. Use `mapper.tgz` and
`platform.tgz` from the same build.

To build archives for all three platforms without publishing, run the
[Release workflow](.github/workflows/release.yml) with **Publish** unchecked.
Pull requests and pushes to `main` already test installation and Go calls on
[Linux](.github/workflows/ci.yml), [macOS](.github/workflows/macos.yml)
and [Windows](.github/workflows/windows.yml).

## Explore test gaps

CI runs fast-check and rapid with a fixed seed and exercises the
Go fuzz seed corpus. To explore more inputs locally, raise the number of
cases or give the Go fuzzer a time budget.

```sh
FC_RUNS=1000 FC_SEED=312 bazel run -c opt //:property
go test ./internal/codec -run TestNullableCollectionsRoundTrip -rapid.checks=1000 -rapid.seed=312
go test ./internal/codec -run '^$' -fuzz '^FuzzStringEncoding$' -fuzztime=30s
bazel run -c opt //:mutation
```

Replay failures with the reported seed and keep the smallest failing input as
a regression case. The mutation target pairs selected source files in
`stryker.config.json` with fast unit tests in `vitest.mutation.config.ts`.
Open the HTML report and check whether a surviving mutation changes observable
behavior. Add a regression case if it does. Run `//:check` and `//:types`
separately to catch type errors.

## Run container tests

Use Docker on Linux x64 with kernel 5.14 or later for the isolation test.
Older kernels cannot reserve writable pages before concurrent workers fill
shared memory. The full `resource-pressure` suite needs cgroup v2 to check
resource limits inside the container. Run a single suite with
`bazel test -c opt //:containers-resource-pressure`, or run them all with
`bazel test -c opt --local_test_jobs=1 //:containers`.

| Suite               | What to verify                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `deployment`        | A prebuilt app can stream, handle callbacks and cancel without Go installed.                                                                                 |
| `resource-pressure` | Startup and large transfers recover on 64 MiB of shared memory. Transfers succeed on 256 MiB. A separate run limits CPU, memory, tasks and file descriptors. |
| `fault-recovery`    | Canceled calls release capacity, a killed worker restarts and an orphan exits.                                                                               |
| `isolation`         | Four Node processes share a mount. Killing one worker leaves the other three running.                                                                        |
| `endurance`         | Repeated parallel calls, listener lifetimes and large payloads reuse a worker and release deadline timers.                                                   |
| `compatibility`     | The packaged app runs on Node 24 (Ubuntu 26.04) and Node 26 (Debian 13).                                                                                     |

To change the endurance workload, set the number of rounds, concurrent
small calls per round and size of the separate large echo in bytes.

```sh
bazel test -c opt //:containers-endurance --test_output=all \
  --test_env=CONTAINER_ROUNDS=100 --test_env=CONTAINER_CONCURRENCY=32 \
  --test_env=CONTAINER_BYTES=2097152
```

The Containers workflow runs deployment and core pressure and recovery
checks on pull requests. Pushes to main add the remaining pressure and
recovery cases, isolation and a short endurance run. The nightly run
includes all suites. To reproduce a failure, select a suite in Run workflow
and use the workload recorded in the `container-logs` artifact. Compare
Node and Go memory samples after garbage collection and shared memory in
bytes before and after worker shutdown. See [worker sizing](docs/workers.md#linux-shared-memory).

## Before opening a pull request

- Link the issue and describe how a caller can observe the change.
- For type changes, cover the Go signature, inferred TypeScript type and runtime
  conversion. Add Vitest type cases under `tests/types` and exercise the worker
  with a real import when behavior crosses the process boundary.
- For process or buffer lifetime changes, run the [container tests](#run-container-tests).
- For performance changes, report the workload and [benchmark results](docs/benchmarks.md).
  PR checks skip stress tests and benchmarks.
- Record the checks you ran and any platform or packaging limitations in the
  [pull request template](.github/pull_request_template.md).
