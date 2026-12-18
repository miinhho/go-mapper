# Build with TypeScript

Use this path if `tsc` already emits your JavaScript. Start with the
[Node ESM project](../getting-started.md) and build on the same platform
as your server (Linux x64 with glibc, macOS arm64 or Windows x64).

```sh
npx tsc --runExternalCode
npx go-mapper build
```

`tsc` checks the calls and writes `dist/main.js`. `go-mapper build` reads
that JavaScript to find Go imports and writes the workers and bindings to
`dist/.go/`. Keep the Go sources available until both steps finish.

Use relative paths in imports and re-exports. For a dynamic import, write
`await import("./main.go")` rather than `await import(path)`. The build
can't discover a path computed at runtime.

## Use a different project layout

By default the CLI reads `tsconfig.json` and scans its `outDir` (or `dist`
if unset). If your app uses `tsconfig.app.json`, emits to `build/` and maps
`src/main.ts` to `build/main.js`, use:

```sh
npx tsc --runExternalCode -p tsconfig.app.json --outDir build
npx go-mapper build --project tsconfig.app.json --root-dir src --out-dir build
```

`--root-dir` tells the mapper which source directory corresponds to the
output directory. Set it explicitly if the build reports `Ambiguous sources`.
For this layout, deploy `build/` and start `build/main.js` instead.

## Run the starter on the server

Copy `package.json`, `package-lock.json` and all of `dist/`, including the
hidden `.go/` directory. Keep `go-content-mapper` in `dependencies` and
leave optional dependencies enabled for its native addon. Preserve worker
execute permissions. From the deployment directory, run:

```sh
npm ci --omit=dev
node --import go-content-mapper/prebuilt dist/main.js
```

You should see `Hello Go (feat: TypeScript)` without installing Go.
If Node can't find a binding, [check the deployed paths](../troubleshooting.md#no-prebuilt-go-binding).
