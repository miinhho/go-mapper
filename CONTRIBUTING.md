# Contributing to Go Content Mapper

Run commands from the repository root. Choose [Docker Compose](#develop-with-docker-compose)
to use the project's Linux toolchain, or [set up Linux locally](#build-from-a-linux-checkout).
If your environment is ready, [choose a check for your change](#check-your-changes).

## Develop with Docker Compose

The development image targets Linux amd64 and includes Go, Node.js, pnpm
and Bazelisk. Use Docker with Linux containers.

```sh
docker compose up -d --build development
docker compose exec development bash
```

Inside the service, run `pnpm install --frozen-lockfile` for editor tooling
and formatting. You can run the [Bazel checks](#check-your-changes) directly.
When you're done, exit the shell and run `docker compose down` on the host.
Compose keeps dependencies and caches in named volumes between runs.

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
```

Replay failures with the reported seed and keep the smallest failing input as
a regression case.

### Run mutation tests

Run [Gremlins](https://github.com/go-gremlins/gremlins) for the Go packages
you changed. Bazel prepares the native libraries for cgo. The first run
downloads the pinned tool through Go.

```sh
bazel run -c opt //:mutation-go -- ./internal/protocol ./internal/worker
bazel run -c opt //:mutation-go -- ./internal --dry-run
```

With no arguments, `//:mutation-go` checks all packages under `internal/`.
Arguments after `--` go to `gremlins unleash`. Use `--dry-run` to estimate the
scope before running the mutants. Inspect `LIVED` mutations for missing
assertions and `NOT COVERED` lines for execution paths the tests never reach.

For TypeScript, run `bazel run -c opt //:mutation`. Stryker pairs selected
source files in `stryker.config.json` with tests in `vitest.mutation.config.ts`
and writes an HTML report. Run `//:check` and `//:types` separately to catch
type errors.

For either tool, add a regression case when a surviving mutation changes
observable behavior.

## Before opening a pull request

- Link the issue and describe how a caller can observe the change.
- For type changes, cover the Go signature, inferred TypeScript type and runtime
  conversion. Add Vitest type cases under `tests/types` and exercise the worker
  with a real import when behavior crosses the process boundary.
- For performance changes, report the workload and [benchmark results](docs/benchmarks.md).
- Record the checks you ran and any platform or packaging limitations in the
  [pull request template](.github/pull_request_template.md).
