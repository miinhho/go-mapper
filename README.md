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

Use Node.js 24.13.1 or later, TypeScript 7.1.1-rc, Go and a C compiler
for cgo. [Set up your project](docs/node.md#set-up-a-project) with the
local package and save the two files above. From the project root, run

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
