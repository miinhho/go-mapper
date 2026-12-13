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
Use [the Fastify service](examples/fastify) to test a consumer. It uses npm
to install the local package. The repository workspace uses pnpm.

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

## Before opening a pull request

- Link the issue and describe how a caller can observe the change.
- For type changes, cover the Go signature, inferred TypeScript type and runtime
  conversion. Add Vitest type cases under `tests/types` and exercise the worker
  with a real import when behavior crosses the process boundary.
- For process or buffer lifetime changes run `bazel run -c opt //:stress`.
  Include the workload and [benchmark results](docs/benchmarks.md) for performance changes.
  Both are manual checks.
- Record the checks you ran and any platform or packaging limitations in the
  [pull request template](.github/PULL_REQUEST_TEMPLATE.md).
