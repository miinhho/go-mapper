# Go Content Mapper

Import an exported Go function in a Node.js ESM application. TypeScript
checks the arguments against the Go signature, and `await` gives you the
result from a local Go process.

```go
// main.go
package greeting

func Greet(language string) string {
    return "Hello Go (feat: " + language + ")"
}
```

```ts
// main.ts
import { Greet } from "./main.go";

console.log(await Greet("TypeScript"));
```

## Try it

Use Node.js 24.13.1 or later, Go 1.26 or later and a C compiler for cgo.
Copy [the basic template](template/basic/) into your project directory.
From that directory, run

```sh
npm install
npm run check
npm start
```

The first call builds the Go worker and prints

```text
Hello Go (feat: TypeScript)
```

Try `Greet(42)` and run `npm run check` again. TypeScript reports that
the Go function expects a string.

## Guides

- [Add the mapper to an existing Node.js project](docs/node.md#set-up-a-project)
- [Pass values and handle Go errors](docs/types.md)
- [Build and deploy with TypeScript, SWC or esbuild](docs/node.md#build-for-production)
- [Choose which packages share state and set call deadlines](docs/workers.md)
- [Build and test the mapper from source](CONTRIBUTING.md)
- [Measure startup and call latency](docs/benchmarks.md)

[MIT license](LICENSE)
