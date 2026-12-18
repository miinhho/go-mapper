# Run Go imports directly in Node.js

Preload `go-content-mapper/register` to run your TypeScript entry without
building JavaScript or Go workers ahead of time.

## Set up a project

[Add the mapper to your ESM project](getting-started.md). Replace
`src/main.ts` below with your app's entry file.

## Check types and run locally

```sh
npx tsc --noEmit --runExternalCode
node --import go-content-mapper/register src/main.ts
```

The first command checks your calls against the Go signatures. The second
runs the app and builds a worker the first time you call a Go function.
Node doesn't run the type check for you.

For a script that exits after each run, add `--watch` to rerun it when
you edit the TypeScript entry:

```sh
node --watch --import go-content-mapper/register src/main.ts
```

A running server doesn't need `--watch` to pick up a Go function edit.
Send another request after saving. The mapper rebuilds the affected worker
without restarting Node. [Restart Node](development.md#constants-and-exports)
if you change imported constants, exports or project settings.

## Build for production

With [TypeScript](integrations/typescript.md) or [SWC](integrations/swc.md),
run `go-mapper build` after emitting JavaScript. Switch the preload to
`go-content-mapper/prebuilt` and run the emitted entry:

```sh
node --import go-content-mapper/prebuilt dist/main.js
```

If you [bundle with esbuild](integrations/esbuild.md), run the bundle
directly without a preload. See [what to deploy](deployment.md) for the
files and dependencies each build needs.
