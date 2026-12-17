<p align="center">
  <img src="docs/go-mapper.svg" width="160" height="160" alt="">
</p>

<h1 align="center">Go Content Mapper</h1>

Import Go functions directly into TypeScript with automatic type inference
and native Go execution.

```ts
import { Greet } from "./main.go";

const message = await Greet();
console.log(message);
```

## Try it

Use Linux x64 (glibc), macOS arm64 or Windows x64. Local development
requires Node.js 24.13.1 or later, Go 1.26 or later with cgo support,
and a C compiler. Copy the contents of the
[basic template](template/basic/) into a new directory. From that directory,
install the dependencies, check the types and run the example.

```sh
npm install
npm run check
npm start
```

## Installation

In an existing Node.js project, set `"type": "module"` in `package.json`.
Install the mapper and the TypeScript version it supports. Keep optional
dependencies enabled so npm can install the native package for your platform.

```sh
npm install go-content-mapper
npm install -D typescript@7.1.1-rc @types/node@24
```

Add `contentMappers` at the top level of `tsconfig.json`, alongside
`compilerOptions`.

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2024",
    "types": ["node"]
  },
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

Use your existing Go module or run `go mod init example.com/app` at the
project root. For a project with source files under `src/`, see the
[Node.js guide](docs/node.md#check-types-and-run-locally).

## Guides

- [Add the mapper to an existing Node.js project](docs/node.md#set-up-a-project)
- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
