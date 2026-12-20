# Contributing to Go Content Mapper

Run commands from the repository root. Choose [Docker Compose](#develop-with-docker-compose)
to use the project's Linux toolchain, or [set up Linux locally](#build-from-a-linux-checkout).
If your environment is ready, [choose a check for your change](#check-your-changes)
or [prepare your pull request](#before-opening-a-pull-request).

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
toolchain, Go 1.27 with cgo, Node.js 24.13.1 or later, npm, tar and Bazelisk.
Run Bazelisk as `bazel` so it picks up the version in `.bazelversion`.
Use the pnpm version in `package.json` for linting and editor tooling.

The Linux x64 addon and IPC library target glibc 2.28 through
hermetic-llvm. Go builds the worker with your local C toolchain.
If you plan to run it on several Linux versions, build it on the oldest
one you support.

```sh
pnpm install --frozen-lockfile
export GOROOT="$(go env GOROOT)"
bazel build //:pkg
```

To try the local build in another project, run
`realpath bazel-bin/packages/go-content-mapper/pkg` in this checkout.
In the other project, run `npm install --install-links /absolute/path/to/pkg`
with the path you just printed. This replaces the
`npm install go-content-mapper` step in [Getting started](docs/getting-started.md).

## Update Go build files

After adding or removing Go packages, changing imports or editing
`//go:embed` directives, run the following from the repository root.

```sh
bazel run //:gazelle
bazel test //:gazelle_test
```

The first command updates BUILD files under `cmd`, `internal`,
`native/cgolink` and `tools/runtime_deps`. The second checks for pending changes
without writing files. Commit the generated BUILD changes with your Go changes.

The `# keep` comments preserve source globs so existing targets pick up
new files automatically. For packages with explicit file lists, rerun
Gazelle when adding, renaming or removing files. Keep native dependencies
and test settings in the package's BUILD file.

Go libraries under `internal/runtime` contribute their non-test Go files,
embedded assets and licenses to the worker bundle automatically.

### Update worker dependencies

When adding or removing a runtime dependency or changing its version,
use the root `go.mod` and `go.sum` to pin the upstream module. Import new
packages by their upstream paths in the runtime, then run the updater.

```sh
bazel run //:update_runtime_deps
```

The command uses Bazel's Go SDK to collect dependencies, rewrites their
imports under `internal/runtime/third_party` and runs Gazelle. It replaces
the entire generated directory, including any manual edits. Commit the
updated imports and generated files together, including the original
`modules.txt` from `go mod vendor`.

Linux CI checks the root `go.mod` against `third_party/modules.txt`.
Changes to requirements or replacements can require a refresh even when
the worker does not import the affected module. To run the same check
locally, use `bazel build //internal/runtime:validate_deps`. If Go reports
`inconsistent vendoring`, run `bazel run //:update_runtime_deps` instead
of running `go mod vendor` at the repository root.

## Check your changes

Start with the smallest check that exercises your change. For example, if
you change a Go type mapping, run `//:types` to check the TypeScript type
and `//:integration` to check the value that reaches Node.

| What to check                                                    | Command                                            |
| ---------------------------------------------------------------- | -------------------------------------------------- |
| TypeScript implementation                                        | `bazel test //:check`                              |
| TypeScript and native unit tests                                 | `bazel test //:unit`                               |
| Types inferred from Go signatures                                | `bazel test //:types`                              |
| Go worker dispatch                                               | `bazel test //internal/runtime/worker:worker_test` |
| Importing, building and calling Go from Node                     | `bazel test -c opt //:integration`                 |
| Installing the packed mapper and calling Go outside the checkout | `bazel test -c opt //:verify`                      |

Run `bazel test //:unit //internal/...` for all unit tests. The recursive
pattern picks up new Go test packages in both the root module and the
worker module under `internal/runtime`.

Choose one or more integration targets to run only the relevant tests.
Use `//tests:core`, `//tests:cli` or `//tests:compatibility` for mapper behavior,
command-line builds or comparisons across execution modes. The adapter
targets are `//tests:node`, `//tests:esbuild`, `//tests:vite`, `//tests:next`
and `//tests:nuxt`.

```sh
bazel test -c opt //tests:next
bazel test -c opt //tests:vite //tests:esbuild
```

Bazel prepares and caches the installed packages each target needs.
Run `//tests:vite_dev`, `//tests:next_revision` or `//tests:esbuild` to
exercise workspace code without installing a consumer app.

To filter files, pass `--test_arg` to a single Vitest target. For Vite SSR
and Next.js app tests, use `//tests:vite_ssr` and `//tests:next_app`.

```sh
bazel test //tests:unit --test_arg=tests/core/
bazel test //tests:unit --test_arg=bench/tests/
bazel test -c opt //tests:next_app --test_arg=development.test.ts
```

For changes to shared state, also run the Go race detector.

```sh
bazel test --@rules_go//go/config:race \
  //internal/analyzer:analyzer_test \
  //internal/runtime/binding:binding_test \
  //internal/runtime/codec:codec_test \
  //internal/runtime/ipc:ipc_test \
  //internal/runtimecheck:codec_test \
  //internal/runtime/worker:worker_test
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
pnpm exec depcruise --config .dependency-cruiser.cjs packages/go-content-mapper/src
export CGO_CPPFLAGS="-I$PWD/native/include"
golangci-lint run
(cd internal/runtime && golangci-lint run)
go run github.com/fe3dback/go-arch-lint@v1.19.3 check
```

## Check a release candidate

To test an unpublished version locally, run
`bazel build -c opt //:packages`. Install both archives from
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
go test ./internal/runtimecheck -run TestNullableCollectionsRoundTrip -rapid.checks=1000 -rapid.seed=312
go -C internal/runtime test ./codec -run '^$' -fuzz '^FuzzStringEncoding$' -fuzztime=30s
bazel run -c opt //:mutation
```

Replay failures with the reported seed and keep the smallest failing input as
a regression case. The mutation target covers all TypeScript files under
`packages/go-content-mapper/src` and runs the unit tests except benchmark tests.
Open the HTML report and check whether a surviving mutation changes observable
behavior. Add a regression case if it does. Run `//:check` and `//:types`
separately to catch type errors.

### Run Go mutation tests

Use `//:gremlins` for a local mutation run. Bazel supplies Gremlins and the
worker's native libraries. Put Go 1.27 and a working C compiler on your
`PATH` for the tests. Run from the repository root and select packages
from one Go module per invocation.

Start with a dry run to check the tests and list mutants without running
each mutation. The analyzer belongs to the root module. IPC and worker
belong to the module under `internal/runtime`.

```sh
bazel run -c opt //:gremlins -- unleash ./internal/analyzer --dry-run
bazel run -c opt //:gremlins -- unleash ./internal/runtime/ipc ./internal/runtime/worker --dry-run
```

To test one package, save its report in the checkout. Use the module name
and the path in each mutant ID to locate the source. For example,
`ipc/bus.go` in the runtime module means `internal/runtime/ipc/bus.go`.

```sh
mkdir -p .go-mapper
bazel run -c opt //:gremlins -- unleash ./internal/runtime/ipc --workers 2 --output .go-mapper/ipc.json
```

Replay an ID from the report after changing a test. With `--test-selection`,
the JSON report lists the tests that detected the mutation in `killed_by`.
Refresh the ID if the source changes.

```sh
bazel run -c opt //:gremlins -- unleash ./internal/runtime/ipc \
  --mutant 'ipc/bus.go:Bus.Exchange:CONDITIONALS_NEGATION#6' \
  --test-selection --output .go-mapper/replay.json
```

## Before opening a pull request

Use the [pull request template](.github/pull_request_template.md). Keep the
description focused on the current diff. A small fix can take a sentence per section.

- **Purpose** — Link the issue and explain who benefits, what changes for
  them and why the approach works. Call out new requirements, compatibility
  limits and migration steps when they apply.
- **Test Plan** — Give reviewers a way to check the expected behavior.
  For a bug, include the conditions that trigger it. For documentation,
  describe the task a reader should be able to complete.
- **Test Result** — Report what you ran, what happened and any gaps that
  affect confidence in the change. Distinguish a focused reproduction from
  an end-to-end test. Summarize the evidence and link longer logs if needed.

Choose checks that cover the claims you make.

- For type changes, cover the Go signature, inferred TypeScript type and runtime
  conversion. Add Vitest type cases under `tests/core/types` and exercise the worker
  with a real import when behavior crosses the process boundary.
- For performance changes, report the workload and [benchmark results](docs/benchmarks.md).

### Independent review for AI-assisted changes

If AI wrote or modified any code, tests or documentation in the PR, get
an independent review before opening it, including as a draft. A person or
agent who did not contribute to the change can review it.

1. Give the reviewer the target branch commit (base SHA), your proposed head
   SHA, the full PR diff, the proposed description and the results of relevant checks.
2. Ask them to check the approach, compatibility and evidence against the
   linked issue. Resolve all blocking findings, rerun affected checks and
   have the reviewer verify the fixes against the updated diff.
3. In **Independent Review**, record the reviewed base and head SHAs, the
   outcome, how you resolved findings and any material review limitations.

Before opening the PR, pushing an update or marking it ready, confirm the
review still covers the current base, head and claims. If either commit
changes or you materially revise a claim or its evidence, get a fresh
review and update the record. If you cannot obtain the required review,
hold the submission or update until you can.
