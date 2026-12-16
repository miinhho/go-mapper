# Changelog

## [0.1.0-beta.2] - 2026-12-16

### Upgrading from beta.1

- **Stricter type checks.** TypeScript now rejects a `UserID` returned by Go
  where a `ProductID` is expected, even if both are defined as `int64`.
  Plain literals like `42n` still work for either. See [defined scalar types](docs/types.md#defined-scalar-types)
  for examples using `FromGo<T>`.
- **[esbuild deployments](docs/node.md#esbuild).** After rebuilding,
  you can omit the separate IPC shared library. Keep `mapper.node` alongside the workers.

### Streams and progress updates

- Read Go `iter.Seq[T]` and `iter.Seq2[T, error]` results as they arrive
  with [`for await...of`](docs/types.md#iterating-over-go-results).
  Breaking out of the loop cancels the Go context.
- Show progress during a long-running Go call with a
  [TypeScript callback](docs/types.md#reporting-progress). Updates arrive
  in order, even when the callback is asynchronous.

### More Go values in TypeScript

- Import [Go constants](docs/types.md#importing-constants) alongside functions,
  as in `import { Active, SaveState } from "./status.go"`. Restart Node
  after changing a constant to reload its value.
- Pass a tree of nested objects to a [recursive Go struct](docs/types.md#recursive-structs-and-size-limits)
  such as `type Node struct { Children []*Node }`. Cycles are rejected.
- Use a [JavaScript `Map`](docs/types.md#collections-and-pointers) for Go maps
  with integer or boolean keys. String keys still use plain objects.
- Pass nested arrays and plain objects to Go [`any` or `interface{}`](docs/types.md#dynamic-values).
  For example, Go receives `{ count: 3 }` as a `map[string]any` with a `float64` value.
- Preserve [JSON data](docs/types.md#json-values) exactly. `json.RawMessage`
  carries the original bytes, and `json.Number` keeps strings like `"1.00e2"` intact.

### Fixes

- If a worker fails to start, all calls waiting for it now report the same
  [startup error](docs/workers.md#if-the-worker-fails-to-start). The next
  call starts a new worker.
- You can still call prebuilt Go functions when a Node.js `beforeExit` handler
  schedules more work.

## [0.1.0-beta.1] - 2026-12-14

Initial beta release. Import Go functions from TypeScript with inferred
types and run them in native Go workers from Node.js.

[0.1.0-beta.2]: https://github.com/miinhho/go-mapper/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/miinhho/go-mapper/releases/tag/v0.1.0-beta.1
