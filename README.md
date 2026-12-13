# Go Content Mapper

Import Go functions into TypeScript and execute them using a native Go worker.
The TypeScript Content Mapper derives declarations from Go source for type
checking and editor navigation. A Node preload handles development imports,
and production uses precompiled workers through a separate Node preload.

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

## Development

Use Node.js 24.13.1 or newer, Go 1.26 or newer, and golangci-lint v2.16.0.
The workspace pins the TypeScript version used by the Content Mapper integration.

```sh
npm ci
npm run verify
```

`npm run verify` runs the same format, lint, build, type-check, and test
steps as CI. Use `npm run format` to apply formatting.

`npm run build` stages a host analyzer alongside the portable Go sources.
Use `npm pack --workspace go-content-mapper` for local development.
For release archives, `make pack` stages and verifies the main package and
six version-matched optional packages under `dist/npm/archives`. npm selects
the analyzer for Linux, macOS or Windows on x64 or arm64. Missing optional
binaries are built from source on demand. Go is required for analysis and
worker builds. Create release archives on Ubuntu to preserve executable bits.

`make bench` saves raw Go, TypeScript and worker samples to `.go-mapper/bench`.
Run a single suite with `make bench-go`, `make bench-ts` or `make bench-integration`.
Compare matching reports with `make bench-compare BASE=before.json CURRENT=after.json`.

For Go worker changes, run `make bench-snapshot` on each clean commit. Use both printed hashes in
`make bench-pair BASE=<first> CURRENT=<second>` on the same host. This alternates the two Go test
binaries and prebuilt workers for six rounds, saving JSON and raw Go output for benchstat. Keep the
benchmark, schema and TS client identical. Request percentiles measure individual calls. Go samples
are run averages. The in-memory Connect handler includes a response recorder. Raw Node HTTP replay, Connect adapter
replay and the full client all use the same Worker and include per-call deadline setup. Their timings overlap.

Run `make stress` manually or choose `stress-concurrency`, `stress-memory`,
`stress-lifecycle`, `stress-recovery` or `stress-deadlines`. The deadline probe counts live Node
timeout resources after warmed-up sequential calls settle. Tune the load with `STRESS_ROUNDS`,
`STRESS_CONCURRENCY`, `STRESS_CYCLES` and `STRESS_BYTES`. Memory samples
describe the run and do not establish a leak threshold.

## Call deadlines

The worker has 10 seconds to report that it is ready. Each call then has
its own 10-second response deadline. Building the worker and waiting for
startup do not consume that deadline.

If the deadline expires, the promise rejects with an error named
`TimeoutError`. Other calls can keep using the same worker. The Go function
may still finish and apply side effects after the rejection. The mapper
never retries the call automatically. Check whether a change took effect
before retrying an operation that could apply it twice.

## Bundle an application

```sh
npm run build
npm run bundle -- path/to/entry.ts --out-dir dist
node dist/app.mjs
```

The build uses the nearest `tsconfig.json` and requires it to include the entry point.
Pass `--project <tsconfig>` to specify a different project. Use a dedicated
output directory for each application so a rebuild can replace its previous bundle.

Publication commits when the staged directory becomes the output directory.
If installation fails, the CLI restores the previous output or reports where
it was retained. Cleanup warnings after installation leave the new app active.

Use a local output directory where publishers share the same host and process
IDs. After an interruption, retry the build. If the lock owner has exited, the
CLI restores a displaced bundle before proceeding. For an unrecognized lock or
a reused process ID, stop all publishers first. Inspect `<output>.go-mapper-lock`
and any sibling `.go-mapper-*` staging directories. If the output is missing,
move the matching `previous` directory back to the output path. Move the lock
aside only after preserving any backups, then retry the build.

Deploy the JavaScript bundle with the worker executables it references. The
target needs Node.js and compatible worker binaries for its OS and
architecture.

## License

[MIT](LICENSE)

### Shared memory experiment

`make build-shm` builds the Boost.Interprocess queue library and its Node-API client.
Install Boost headers, Python, node-gyp's platform C++ build tools and a C compiler for cgo.
Set `BOOST_ROOT` to the directory containing `boost/` if it is outside the default include path.
Windows development uses MSVC for the addon and MinGW-w64 GCC on PATH for Go.

Set `GO_MAPPER_SHM_ADDON` to the absolute path of `.go-mapper/native/shm.node` during both
worker build and execution. Keep the matching queue library beside it. Unset the variable to use
Connect. Rebuild prebuilt workers when switching to shared memory. These local binaries are not
included in the npm package.

The worker and Node load the same queue library. Each session has two private queues of 16 messages
each, with a 1 MiB encoded limit in either direction. The client admits 16 active calls and up to
256 waiting calls or 16 MiB of queued payloads, whichever fills first. Calls exceeding those limits
reject. A cancelled call occupies capacity until Go finishes it. A local pipe or Unix socket carries
notifications and cancellation only. Payloads are copied into process-owned memory.

Use `make test-shm` for integration tests, `make stress-shm` for manual stress runs and
`make bench-shm` to compare both transports on the same worker executable.
