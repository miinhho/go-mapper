# Contributing to Go Content Mapper

## Develop with Docker Compose

With Docker running Linux containers, run these commands from the checkout.
The development image targets Linux amd64. No editor, host SDK or host
Bazel installation is required.

```sh
docker compose up -d --build development
docker compose exec development bash
```

Inside the service, run the same Bazel commands as on Linux. Run
`pnpm install --frozen-lockfile` for editor tooling and formatting.
Compose keeps Linux dependencies and caches in named volumes. Stop the
service with `docker compose down`. For a single command from the host,
use `docker compose run --rm development bazel test -c opt //:containers`.

Use only trusted checkouts. The development service has control of the
host Docker daemon through `/var/run/docker.sock`. Testcontainers starts
sibling containers and copies artifacts into them without forwarding
the socket or mounting checkout paths. The deployment test installs the
two release archives in a fresh Node image and calls a prebuilt Go function.
Docker image pulls and npm dependency installation require network access.

## Build from a Linux checkout

For the full test suite, use Linux x64 with glibc. Install Git, a C/C++
toolchain, Go 1.27 with cgo, Node.js 24.13.1 or later, npm and Bazelisk.
Run Bazelisk as `bazel` so it picks up the version in `.bazelversion`.
Use the pnpm version in `package.json` for linting and editor tooling.

Bazel downloads LLVM and a pinned glibc 2.28 sysroot for the Linux x64
addon and IPC library. Go builds your application's worker with the local
C toolchain, so build it on the oldest Linux environment you deploy to.

```sh
pnpm install --frozen-lockfile
export GOROOT="$(go env GOROOT)"
export npm_execpath="$(npm root -g)/npm/bin/npm-cli.js"
bazel build //packages/go-content-mapper:pkg
```

Run `realpath bazel-bin/packages/go-content-mapper/pkg`. In a separate
project, use `npm install --install-links /absolute/path/to/pkg` in place of
`npm install go-content-mapper@beta` in the [Node setup guide](docs/node.md).

## Check your changes

Choose the smallest check that exercises the behavior you changed.

| What to check                                                      | Command                                         |
| ------------------------------------------------------------------ | ----------------------------------------------- |
| TypeScript implementation and unit tests                           | `bazel test //:check //:unit`                   |
| Types inferred from Go signatures                                  | `bazel test //:types`                           |
| Go worker dispatch                                                 | `bazel test //internal/worker:worker_test`      |
| All internal Go packages and native IPC                            | `bazel test //internal/... //native/tests:unit` |
| Importing, building and calling Go from Node                       | `bazel test -c opt //:e2e`                      |
| Deploying a prebuilt application to a clean Node image with Docker | `bazel test -c opt //:containers`               |
| Installing the packed mapper and calling Go outside the checkout   | `bazel test -c opt //tools/release:verify`      |

For changes to shared state, also run the Go race detector.

```sh
bazel test --@rules_go//go/config:race //internal/binding:binding_test //internal/codec:codec_test //internal/worker:worker_test
```

## Format and lint

Use `pnpm exec oxfmt --write` and `gofmt` to format changed files.
Install the [golangci-lint version used in CI](.github/workflows/ci.yml).

```sh
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
export CGO_CPPFLAGS="-I$PWD/native/include"
golangci-lint run
go run github.com/fe3dback/go-arch-lint@v1.19.3 check
```

## Check a release candidate

Run `bazel build -c opt //tools/release:packages` to inspect the archives
under `bazel-bin/tools/release/`. Install both `mapper.tgz` and the matching
`platform.tgz` together when trying an unpublished version.

To check all three platforms, select [Release](.github/workflows/release.yml)
in GitHub Actions, choose your branch and leave **Publish** unchecked.
Each runner installs the mapper and its native package in a temporary
project, then calls `Add(40, 2)` from TypeScript and checks for `42`.

## Explore test gaps

PR checks run the fast-check and rapid properties with a fixed seed, plus Go fuzz
seeds. Run longer searches manually from a checkout.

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

## Exercise shared memory pressure

From the development service or a Linux host with Docker, run the manual
probe. It builds one worker and runs it in two fresh Node containers with
private 64 MiB and 256 MiB shared memory mounts.

```sh
bazel run -c opt //:stress-shm
```

The probe checks single-worker request and response failures,
then four workers sharing the mount. It reports sampled usage in bytes during
echo bursts, after cancellation, after a forced worker exit and after shutdown.
Only the smaller mount should report pressure. See [worker sizing](docs/workers.md#linux-shared-memory).

## Before opening a pull request

- Link the issue and describe how a caller can observe the change.
- For type changes, cover the Go signature, inferred TypeScript type and runtime
  conversion. Add Vitest type cases under `tests/types` and exercise the worker
  with a real import when behavior crosses the process boundary.
- For process or buffer lifetime changes run `bazel run -c opt //:stress`.
  Include the workload and [benchmark results](docs/benchmarks.md) for performance changes.
  Both are manual checks.
- Record the checks you ran and any platform or packaging limitations in the
  [pull request template](.github/pull_request_template.md).
