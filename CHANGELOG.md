# Changelog

## [0.1.0-beta.2] - 2026-12-16

### Added

- Async iteration over Go `iter.Seq[T]` and `iter.Seq2[T, error]` results.
- TypeScript progress callbacks for Go functions.
- Named imports for exported Go constants.
- Support for recursive Go structs and maps with integer or boolean keys.
- Support for `any`, `interface{}`, `json.RawMessage` and `json.Number`.
- `FromGo<T>` for annotating Go return values.

### Changed

- TypeScript now distinguishes Go scalar types with the same underlying type.
- Go workers no longer require a separate IPC shared library.

### Fixed

- All calls waiting for a worker now receive the same startup error.
- Prebuilt Go functions remain callable after Node.js resumes from `beforeExit`.

## [0.1.0-beta.1] - 2026-12-14

Initial beta with typed Go imports and native execution in Node.js.

[0.1.0-beta.2]: https://github.com/miinhho/go-mapper/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/miinhho/go-mapper/releases/tag/v0.1.0-beta.1
