# Build with SWC

Keep your SWC build and run `go-mapper build` after it emits JavaScript.
[Configure the mapper in TypeScript](../getting-started.md#add-the-mapper-to-your-project)
to check Go calls separately. If you don't already have the SWC CLI and
compiler, install them with:

```sh
npm install -D @swc/cli @swc/core
```

Set `module.type` to `es6` in `.swcrc` so SWC preserves relative Go imports
in the ESM output. For example:

```json
{
  "module": { "type": "es6", "resolveFully": true },
  "jsc": { "parser": { "syntax": "typescript" }, "target": "es2022" }
}
```

For dynamic imports, use a literal path like `await import("./main.go")`.
`go-mapper build` can't discover a path computed at runtime.

For a project with sources under `src/`, run these commands on the
[server's platform](../deployment.md):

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

If Node can't find a binding, [check the deployed paths](../troubleshooting.md#no-prebuilt-go-binding).
