# Go Content Mapper

Import a Go function from a Node.js ESM application and call it with `await`.
TypeScript reads the Go signature through a Content Mapper. The function runs
in a native Go process with access to Go packages and the standard library.

```go
// src/math/math.go
package math

func Add(a, b int32) int32 { return a + b }
```

```ts
// src/main.ts
import { Add } from "./math/math.go";

const sum = await Add(10, 20);
console.log(sum); // 30
```

## Try it

Use Node.js 24.13.1 or later and TypeScript 7.1.1-rc. Development and
worker builds need Go and a C compiler for cgo.

The release workflow builds native npm packages for Linux x64 (glibc),
macOS arm64 and Windows x64. npm selects the matching optional dependency.
Run the [macOS arm64](https://github.com/miinhho/go-mapper/actions/workflows/macos.yml)
or [Windows x64](https://github.com/miinhho/go-mapper/actions/workflows/windows.yml)
workflow to test a source build, including development and prebuilt calls.

[Set up a Node project](docs/node.md) with the local package, a Go module and TypeScript.

Add the mapper at the top level of `tsconfig.json`.

```json
{
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

In development, the Node preload compiles the worker on first use.

```sh
node --watch --import go-content-mapper/register src/main.ts
```

For production, compile the application and build its workers ahead of time.
With `src` as the source root and `dist` as the output, run these commands
with the project's local executables on PATH.

```sh
tsc --runExternalCode
go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

Deploy all of `dist/`, including `.go/`, with the production dependencies.

## Guides

- [Go and TypeScript values](docs/types.md) covers numbers, nil, records and errors.
- [Build and deployment](docs/node.md) covers TypeScript, SWC and esbuild.
- [Worker lifecycle](docs/workers.md) covers isolation, cancellation and timeouts.
- [Contributing](CONTRIBUTING.md) covers building and testing this repository.
- [Benchmarks](docs/benchmarks.md) explains what each measurement includes.

[MIT license](LICENSE)
