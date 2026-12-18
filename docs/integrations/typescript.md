# Build with TypeScript

If `tsc` emits your JavaScript, add `--runExternalCode` to the compiler
command and run `go-mapper build` after it succeeds. Build on the
[server's platform](../deployment.md) with [the mapper configured](../getting-started.md#add-the-mapper-to-your-project)
in the TypeScript project you compile.

```sh
npx tsc --runExternalCode
npx go-mapper build
```

`tsc` checks the calls and emits JavaScript. `go-mapper build` reads the
emitted files to find Go imports and writes the workers and bindings to
`.go/` inside your output directory. Set `compilerOptions.outDir` to a
separate directory such as `dist` so both commands use the same path.
Keep the Go sources until both steps finish.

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

## Run the emitted JavaScript

Copy `package.json`, `package-lock.json` and all of `dist/`, including the
hidden `.go/` directory. Keep `go-content-mapper` in `dependencies` and
leave optional dependencies enabled for its native addon. Preserve worker
execute permissions. From the deployment directory, run:

```sh
npm ci --omit=dev
node --import go-content-mapper/prebuilt dist/main.js
```

Replace `dist/main.js` with your emitted entry file. You don't need Go on the server.
If Node can't find a binding, [check the deployed paths](../troubleshooting.md#no-prebuilt-go-binding).
