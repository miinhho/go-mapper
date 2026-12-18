# Build with SWC

Keep TypeScript for checking Go calls and let SWC emit JavaScript. In the
[starter project](../getting-started.md), install the SWC CLI and compiler:

```sh
npm install -D @swc/cli @swc/core
```

Save this as `.swcrc` in the project root. Emit ESM so the mapper can find
relative imports such as `import { Greet } from "./main.go"`.
For dynamic imports, use a literal path like `await import("./main.go")`.
`go-mapper build` can't discover a path computed at runtime.

```json
{
  "module": { "type": "es6", "resolveFully": true },
  "jsc": { "parser": { "syntax": "typescript" }, "target": "es2022" }
}
```

Build on the server's platform (Linux x64 with glibc, macOS arm64 or Windows
x64). SWC doesn't type-check the app or compile Go, so run all three steps:

```sh
npx tsc --noEmit --runExternalCode
npx swc src -d dist --strip-leading-paths
npx go-mapper build
```

`--strip-leading-paths` puts `src/main.ts` at `dist/main.js` rather than
`dist/src/main.js`. If you omit the flag, adjust the start command to use
`dist/src/main.js`. For custom layouts, [match your source and output directories](typescript.md#use-a-different-project-layout).

## Run without SWC or Go

Copy `package.json`, `package-lock.json` and all of `dist/`, including
`dist/.go/`. Preserve execute permissions on the workers. The server needs
`go-content-mapper` in `dependencies` and its optional native package.
Run these commands from the deployment directory:

```sh
npm ci --omit=dev
node --import go-content-mapper/prebuilt dist/main.js
```

The starter prints `Hello Go (feat: TypeScript)`. If Node can't find a
binding, [check the deployed paths](../troubleshooting.md#no-prebuilt-go-binding).
