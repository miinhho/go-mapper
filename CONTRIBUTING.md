# Contributing to Go Content Mapper

## Build from a checkout

Work on Linux x64 with glibc. Install a C/C++ toolchain, Git, npm and
Node.js 24.13.1 or later. Use Bazelisk with the pinned Bazel version, Node.js 24 and Go 1.27.
Install the pinned pnpm version from `package.json` for editor tooling.

```sh
pnpm install --frozen-lockfile
export GOROOT="$(go env GOROOT)"
export npm_execpath="$(npm root -g)/npm/bin/npm-cli.js"
bazel build //packages/go-content-mapper:pkg
```

The local package is assembled in `bazel-bin/packages/go-content-mapper/pkg`.
Follow the [Node setup guide](docs/node.md) to try it in a separate project.

## Check your changes

Start with the affected targets. For example, run
`bazel test //internal/worker:worker_test` for dispatcher changes.
The pull request workflow runs these checks on Linux.

```sh
pnpm exec oxfmt --check
pnpm exec oxlint --deny-warnings
export CGO_CPPFLAGS="-I$PWD/native/include"
golangci-lint run
go run github.com/fe3dback/go-arch-lint@v1.19.3 check

bazel test //:unit //native/tests:unit //internal/...
bazel test //:check //:types
bazel test -c opt //:e2e //tools/release:verify
bazel test --@rules_go//go/config:race //internal/binding:binding_test //internal/codec:codec_test //internal/worker:worker_test
```

Use `pnpm exec oxfmt --write` and `gofmt` for formatting. Check
[the workflow](.github/workflows) for tool versions. The package verification
test installs archives into temporary consumer projects.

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
An empty `tsconfigFile` skips Stryker's project-reference rewriting, which uses
the legacy TypeScript JS API. The sandbox contains the whole project config.
Keep running `//:check` and `//:types` separately. Inspect survivors, uncovered
mutations and module initialization errors in the linked HTML report.

## Exercise shared memory pressure

On Linux with unprivileged user namespaces enabled, build the manual probe
once and run it in two private mounts. Each mount disappears when its last
process exits. The probe requires an empty `/dev/shm`.

```sh
probe=$(mktemp)
bazel run -c opt --script_path="$probe" //:stress-shm
for size in 64m 256m; do
  unshare --user --map-root-user --mount --ipc --fork \
    bash -ec 'mount -t tmpfs -o size="$1" tmpfs /dev/shm && exec "$2"' -- "$size" "$probe"
done
```

In a dedicated Docker container with the build toolchain, run
`bazel run -c opt //:stress-shm` with the default mount and again with
`--shm-size=256m`. The probe checks single-worker request and response failures,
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
