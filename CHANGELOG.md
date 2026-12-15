# Changelog

## [0.1.0-beta.2] - 2026-12-16

### Added

- Read Go `iter.Seq[T]` and `iter.Seq2[T, error]` results with
  [`for await...of`](docs/types.md#iterating-over-go-results). Breaking
  out of the loop cancels the Go context.
- Pass [progress callbacks](docs/types.md#reporting-progress) to Go functions.
  Updates arrive in order, and each async callback finishes before the next
  update is delivered.
- [Import exported Go constants](docs/types.md#importing-constants) by name.
  Restart Node after editing an imported constant to pick up its new value.
- Pass [recursive structs](docs/types.md#recursive-structs-and-size-limits)
  as finite trees and use JavaScript `Map` for Go maps with integer or
  boolean keys.
- Pass [nested values](docs/types.md#dynamic-values) to `any` and `interface{}`.
  Use [`json.RawMessage` and `json.Number`](docs/types.md#json-values) to
  preserve JSON bytes and number spellings.

### Changed

- TypeScript now distinguishes [defined Go scalar types](docs/types.md#defined-scalar-types)
  that share an underlying type. For example, a returned `UserID` no longer
  type-checks as a `ProductID`. Use `FromGo<T>` to annotate Go results.
- Go workers now link the IPC library statically. [esbuild deployments](docs/node.md#esbuild)
  still need `mapper.node` alongside the workers, but no longer need a separate
  IPC shared library.

### Fixed

- Calls waiting for a worker now receive the same [startup error](docs/workers.md#if-the-worker-fails-to-start).
  The next call can retry startup.
- Prebuilt Go imports remain callable when Node resumes work after `beforeExit`.

## [0.1.0-beta.1] - 2026-12-14

Initial beta release. Import Go functions from TypeScript with inferred
types and run them in native Go workers from Node.js.

[0.1.0-beta.2]: https://github.com/miinhho/go-mapper/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/miinhho/go-mapper/releases/tag/v0.1.0-beta.1
