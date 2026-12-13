# Go Content Mapper

Import an exported Go function in a Node.js ESM application. TypeScript
checks the arguments against the Go signature, and `await` gives you the
result from a local Go process.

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

Use Node.js 24.13.1 or later, Go 1.26 or later and a C compiler for cgo.
The beta runs on Linux x64 (glibc), macOS arm64 and Windows x64.
In an empty directory, run

```sh
npm init -y
npm pkg set type=module
npm install go-content-mapper@beta
npm install --save-dev typescript@7.1.1-rc @types/node@24
go mod init example.com/app
```

Save the two files above and add `tsconfig.json` at the project root.
For an existing project, see [Node setup](docs/node.md#set-up-a-project).

```json
{
  "compilerOptions": { "module": "NodeNext", "target": "ES2024", "strict": true, "types": ["node"] },
  "include": ["src/**/*.ts"],
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

Check the types and run the application.

```sh
npx tsc --noEmit --runExternalCode
node --import go-content-mapper/register src/main.ts
```

The first command checks the import and the call. The second builds the Go
worker on first use and prints `30`. Try changing `Add(10, 20)` to
`Add("10", 20)` and run the type check again. TypeScript flags the string
because Go's `int32` takes a JavaScript number.

## Guides

- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
