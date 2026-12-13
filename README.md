# Go Content Mapper

Import Go functions into TypeScript and execute them using a native Go worker.
The TypeScript Content Mapper derives declarations from Go source for type
checking and editor navigation. A Node preload handles development imports,
and production uses precompiled workers through a separate Node preload.

The beta packages target Linux x64 with glibc. Development and worker
builds require Go and a C compiler for cgo. The analyzer and worker use
the same cgo build tags. Node and Go exchange Protobuf messages through
iceoryx2 shared memory. The packaged native libraries let application
builds use the mapper without Bazel or Rust.

Try the [Fastify CSV service](examples/fastify) to see a Go import in a Node API.

Go functions returning no values or only `error` become `Promise<void>`.
A non-nil trailing error rejects the promise. Multiple values resolve to a
tuple in declaration order, excluding that trailing error. A leading
`context.Context` is supplied by the worker for the lifetime of the request.
Go code can observe cancellation via `ctx.Done()`. Typed variadic parameters
accept separate arguments. Omitting the tail passes a nil slice.

## Numeric values

Pass ordinary numbers for signed and unsigned integers up to 32 bits, and
bigints for `int`, `uint`, `int64` and `uint64`. Use bigint literals directly
to preserve precision. The worker checks the native word size. Integer
arguments are checked before conversion. Go arithmetic keeps its usual semantics.

Results are primitives with TypeScript brands. For example, an `int32` result
is assignable to `number`, and arithmetic produces a plain number. Import
`int32` from `go-content-mapper/types` to check a value explicitly. Named
records accept primitive fields by default and expose branded fields on return.

Floats use numbers. Finite `float32` inputs round to single precision and
are rejected if rounding would produce infinity or turn a nonzero value into
zero. Both float types support explicit infinities and NaN.

## Time values

Pass `time.Time` as an RFC 3339 string with up to nine fractional digits and
`time.Duration` as a signed 64-bit bigint in nanoseconds. Results use the
`Time` and `Duration` types from `go-content-mapper/types`. Timestamps preserve
the instant and minute-resolution offset. Zone names and monotonic readings
are lost. Go rejects invalid dates and unrepresentable offsets.

## Collections and pointers

| Go                      | TypeScript                  |
| ----------------------- | --------------------------- |
| `[]byte`, `[]uint8`     | `Uint8Array \| null`        |
| `[]T`                   | `Array<T> \| null`          |
| `[N]T`                  | `Array<T> & { length: N }`  |
| `map[string]T`          | `Record<string, T> \| null` |
| `*T` for non-nullable T | `T \| null`                 |

Maps also accept keys defined with an underlying string type. Concrete
generic records such as `sql.Null[int32]` expose their instantiated fields.

Untagged embedded value records promote their exported fields. An explicit
name or a pointer embedding keeps a nested property so nil stays visible.
Duplicate mapped property names are rejected.

Opaque named structs with no exported or embedded fields can round-trip as
strings when they declare both Go text methods and use a pointer receiver for
`UnmarshalText`. Examples include `netip.Addr` and `big.Int`. Go validates
their text format. A `*big.Int` accepts a string or null.

Struct fields with JSON tags keep their mapped names. `omitempty` and
`omitzero` leave the fields required, including when passing zero values.

Use plain objects for maps and explicit `null` for nil. Calls copy values
across the process boundary. Pointer identity and mutations are local to
the worker. Pointers to nullable values, recursive types and non-string
map keys are unsupported.

## Node ESM applications

Install the packed `go-content-mapper` dependency in the application. It includes
the `go-mapper` CLI and runtime hooks. Keep TypeScript 7.1.1-rc and Go on
the build host. Add this top-level entry to
`tsconfig.json` alongside the existing compiler options.

```json
{
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

With `rootDir` set to `src` and `outDir` to `dist`, run the development entry
with `node --watch --import go-content-mapper/register src/main.ts`.

For a TypeScript build use these commands.

```sh
tsc --runExternalCode
go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

SWC can emit ESM with TypeScript configured for type checking only. Keep
relative Go imports intact and use a layout that mirrors the source tree.

```sh
tsc --noEmit --runExternalCode
swc src -d dist --strip-leading-paths
go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

The build reads emitted JavaScript and writes its artifacts under `.go/`
in the output directory. It handles relative static imports, re-exports
and literal dynamic imports. Use `--project` to select a tsconfig,
`--out-dir` to override its output directory (default `dist`), and
`--root-dir` to specify which source directory corresponds to that output.
For SWC retaining the `src` prefix, the entry is `dist/src/main.js`.

Deploy the entire output directory including `.go/` with the production
dependencies. Build workers for the target OS and architecture. The preload
looks for the nearest registration above each importer within its package.
Keep the registration and its importers within the same package boundary.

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

## Development

Use Bazelisk with the pinned Bazel version, Node.js 24 and Go 1.27.
Install the pinned pnpm version from `package.json` for editor tooling.

```sh
pnpm install --frozen-lockfile
export GOROOT="$(go env GOROOT)"
export npm_execpath="$(npm root -g)/npm/bin/npm-cli.js"
bazel build //packages/go-content-mapper:pkg
bazel test //internal/... //native/tests:unit //:unit //:types //:check //:e2e
bazel test -c opt //tools/release:verify
```

Run stress scenarios and benchmarks manually from the checkout.

```sh
bazel run -c opt //:stress
bazel run -c opt //:bench
bazel run -c opt //:bench -- integration
bazel run -c opt //:bench -- ipc
bazel run -c opt --config=ipc-trace //:bench -- ipc-trace
bazel run -c opt //:bench -- scheduling
bazel run -c opt //:bench -- groups
```

On Linux, `ipc` runs the same Node client against separate Go and C++ processes.
`EchoBytes` reflects the serialized bytes. For `Add`, the C++ peer verifies the
four request bytes and returns the same two bytes as Go. Both use the same
iceoryx2 service and deadline path. Use `ipc-trace` to locate delays, then
check totals again with `ipc` and public calls with `integration`.
The Node addon submits available loans on the calling thread and observes
the iceoryx2 listener through libuv. Queued requests snapshot the input.
While requests are outstanding, a timer also checks for missed notifications.
The trace matches serial calls by order using Linux monotonic timestamps.
`request` and `response` include publication, notification and receive.
`handler` spans native request receipt to response publication.
Go substeps and synchronous Node send time overlap the path and must not
be added to the total. The last call flushes native samples and is discarded.

The package is assembled in `bazel-bin/packages/go-content-mapper/pkg`.
The consumer fixtures use npm to install the package in temporary projects.

## Call deadlines

By default the worker has 10 seconds to report that it is ready. Each call
then has its own 10-second response deadline. Building the worker and waiting for
startup do not consume that deadline.

If the deadline expires, the promise rejects with an error named
`TimeoutError`. Other calls can keep using the same worker. The Go function
may still finish and apply side effects after the rejection. The mapper
never retries the call automatically. Check whether a change took effect
before retrying an operation that could apply it twice.

## Bundle an application

Use the esbuild plugin with a Node ESM entry point. The plugin scans
file-backed imports before esbuild hashes worker assets. It uses the active
resolvers for aliases and external modules. Keep Go imports in regular
source files. The scan cannot see imports generated by other plugins in
virtual modules or custom loaders.

```js
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

await build({
  entryPoints: ["src/main.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  plugins: [goModulePlugin()],
});
```

Deploy the entire output directory. Keep the worker executables, Node
addon and shared library alongside the generated JavaScript.

## License

[MIT](LICENSE)
