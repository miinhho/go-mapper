# Changelog

## [0.2.2] - 2026-12-20

### Fixed

- In development, calls that encounter an empty Go file during a save now wait briefly for the write to finish before retrying analysis. If the file stays empty, you still get the Go error.
- [esbuild](docs/integrations/esbuild.md), [Vite SSR](docs/integrations/vite.md) builds in watch mode and [Nuxt](docs/integrations/nuxt.md) now rebuild when you fix a broken local Go dependency, even if the first build failed. You no longer need to edit the importing file or restart the watcher.

[0.2.2]: https://github.com/miinhho/go-mapper/compare/v0.2.1...v0.2.2

## [0.2.1] - 2026-12-20

### Added

- Import Go from a Node.js server built with [Rspack or Rsbuild](docs/integrations/rspack.md). Use `goModulePlugin()` from `go-content-mapper/rspack` to rebuild after Go edits in development and package workers for production.

### Fixed

- On Windows, a [Next.js](docs/integrations/next.md) production build could fail with `EPERM` when a page and a Route Handler imported the same Go file. The build now accepts an identical registration written by another loader.

### Examples

- Call Go from an [Electron](docs/integrations/electron.md) main process and expose a typed operation to a sandboxed [React renderer](examples/electron/).
- Build the same [shipping calculator](examples/rspack/) with Rspack or Rsbuild and run the production bundle without Go.

[0.2.1]: https://github.com/miinhho/go-mapper/compare/v0.2.0...v0.2.1

## [0.2.0] - 2026-12-20

### Upgrading from 0.1.x

TypeScript users need `~7.1.2`. Remove any npm override that pins
`7.1.1-rc`, then run `npm install go-content-mapper@0.2.0 typescript@~7.1.2`
and restart your editor's TypeScript server.

### Added

- Import Go in [Next.js App Router](docs/integrations/next.md) Server Components, Server Actions and Route Handlers with Turbopack. Use `go-mapper next build` for standard and standalone Node.js deployments.
- Import Go in [Nuxt](docs/integrations/nuxt.md) server-only plugins and Nitro routes. The Nuxt module configures TypeScript for both and packages Go workers with the Node.js server.

[0.2.0]: https://github.com/miinhho/go-mapper/compare/v0.1.2...v0.2.0

## [0.1.2] - 2026-12-18

### Fixed

- Non-variadic Go functions now ignore extra arguments from JavaScript. For example, `values.map(Check)` can pass the index and array even when `Check` takes only the value. TypeScript still checks the argument count in direct calls.

### Examples

- Serve a Go catalog with [Fastify](examples/fastify/) or render and search it with [TanStack Start](examples/tanstack-start/), [React Router Framework Mode](examples/react-router/) or [SvelteKit](examples/sveltekit/).

[0.1.2]: https://github.com/miinhho/go-mapper/compare/v0.1.1...v0.1.2

## [0.1.1] - 2026-12-18

### Upgrading from 0.1.0

If you bundle with esbuild on Windows, rebuild into an empty output directory
and deploy the entire bundle. The plugin won't overwrite the old `mapper.node`
with the updated Windows addon.

### Added

- Import Go functions and constants in [Vite Node SSR](docs/integrations/vite.md) with `goModulePlugin` from `go-content-mapper/vite`. The SSR build emits the Go workers and native addon alongside the server output.
- During development, Vite reloads affected server modules after a Go edit, including when you fix a failed import by editing a local Go dependency.

### Fixed

- On Windows, the native addon now loads when the Node executable has been renamed, even if `node.exe` isn't on `PATH`.

[0.1.1]: https://github.com/miinhho/go-mapper/compare/v0.1.0...v0.1.1

## [0.1.0] - 2026-12-17

### Upgrading from the beta

Run `npm install go-content-mapper@0.1.0` to switch from the `beta` tag.
If you ship prebuilt workers, rebuild the application and deploy the
workers and generated bindings together. The worker protocol has changed.

### Added

- Pass TypeScript async iterables to Go `iter.Seq[T]` and `iter.Seq2[T, error]` parameters.
- Return values, tuples or promises from TypeScript callbacks. Go can handle rejections when the callback declares a trailing `error`.
- Keep callbacks active after registration returns with `createListener`.
- Cancel individual calls with an `AbortSignal` and set call or stream timeouts with `withOptions`.
- Set concurrency from 1 to 128 calls per worker with `go-content-mapper.concurrency` or `GO_MAPPER_CONCURRENCY`. The default is 32.

### Changed

- In development, the next call after a detected Go edit rebuilds the affected worker. Calls in progress finish on the old worker.
- Compatible Go packages under different `internal` directories can share a worker.

### Fixed

- The worker runtime no longer overrides the application's selected Go protobuf version.

[0.1.0]: https://github.com/miinhho/go-mapper/compare/v0.1.0-beta.2...v0.1.0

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

[0.1.0-beta.2]: https://github.com/miinhho/go-mapper/compare/v0.1.0-beta.1...v0.1.0-beta.2

## [0.1.0-beta.1] - 2026-12-14

Initial beta with typed Go imports and native execution in Node.js.

[0.1.0-beta.1]: https://github.com/miinhho/go-mapper/releases/tag/v0.1.0-beta.1
