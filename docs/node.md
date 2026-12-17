# Node ESM applications

During development, Node builds a Go worker the first time you call an
imported function. For [production](#build-for-production), build the worker
ahead of time so you can deploy without a Go toolchain.

## Set up a project

The native packages support Linux x64 (glibc), macOS arm64 and Windows x64.
For development and builds, use Node.js 24.13.1 or later, Go 1.26 or later
with cgo support, and a C compiler. In an existing project, check that
`package.json` contains `"type": "module"`. For a new project, run
`npm init -y` and `npm pkg set type=module` first.

Keep optional dependencies enabled. The native package includes the Go
analyzer that TypeScript and your editor need to read Go imports.

```sh
npm install go-content-mapper
npm install --save-dev typescript@7.1.1-rc @types/node@24
```

Use your existing Go module or run `go mod init example.com/app` at the
project root. Create a `src/` directory and copy [main.go](../template/basic/main.go)
and [main.ts](../template/basic/main.ts) into it.

Import each Go function from the file that declares it. In the example,
`src/main.ts` imports `Greet` from `"./main.go"`. Go compiles the whole
package, so `Greet` can call a helper in `src/helpers.go`. If you move
`Greet` to `src/greeting.go`, change the import to `"./greeting.go"` too.

Save this as `tsconfig.json` and select the workspace TypeScript version in
your editor. In an existing config, put `contentMappers` at the top level,
alongside `compilerOptions`.

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2024",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist",
    "types": ["node"]
  },
  "include": ["src/**/*.ts"],
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

## Check types and run locally

The first command lets TypeScript run the mapper to check your calls
against the Go signatures. Only use `--runExternalCode` with packages you
trust. The second command loads `go-content-mapper/register` so Node can
resolve Go imports.

```sh
npx tsc --noEmit --runExternalCode
node --watch --import go-content-mapper/register src/main.ts
```

The example prints `Hello Go (feat: TypeScript)`. With `--watch`, Node
runs the example again when you edit `src/main.ts`. Press Ctrl+C to stop
watching.

If you see `Missing Go analyzer` on a supported platform, run
`npm install --include=optional` and restart your tools.

If an imported function has an `unsupportedGoExport` property, inspect
its value in your editor to find out which part of the signature the
mapper cannot represent. You can expose a Go wrapper with supported types.
See [Go and TypeScript values](types.md) for supported types and error handling.

### When to restart Node

In a long-running app such as a server, `go-content-mapper/register`
picks up Go edits even without `--watch`. A call just after a save may
still use the previous code. Once the mapper detects the edit, the next
call to the affected package rebuilds its worker. If the build fails,
fix the Go code and call the function again.

Calls in progress finish on the old worker. The new worker starts with
fresh package state. If you use [listeners](types.md#listening-after-registration-returns),
register new ones after the old worker exits.

- Restart Node to refresh imported Go constants or pick up changes to the
  exports of an already loaded module.
- After creating, editing or removing `go.mod`, `go.sum`, `go.work` or
  `go.work.sum`, restart Node and any running build watchers to pick up
  the new dependency graph.
- Set Go build options such as `GOFLAGS=-tags=fast` before starting your
  tools. If you change these settings in the environment or with `go env -w`,
  restart Node, build and type-checking watchers, and your editor so they
  use the same settings.

## Vite Node SSR

Use the Vite plugin for server modules that run in Node. Keep Go imports
out of the client graph, including shared modules imported by the browser.
Run `npm install -D vite@^8.4.2` and add the plugin to `vite.config.ts`.

```ts
import { defineConfig } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

export default defineConfig({ plugins: [goModulePlugin()] });
```

With the [project setup](#set-up-a-project) above, save this server entry
as `src/entry-server.ts`. Keep the `contentMappers` setting in `tsconfig.json`
so TypeScript can check the Go imports.

```ts
import { Greet } from "./main.go";

export async function render(): Promise<string> {
  return await Greet();
}
```

For a standalone example, save this as `server.mjs`. Load the server
entry on each development request so Vite can pick up edits to the Go
file and its siblings. Closing Vite releases the development workers.

```js
import { createServer } from "node:http";

let vite;
if (!process.argv.includes("--production")) {
  const { createServer: createViteServer } = await import("vite");
  vite = await createViteServer({
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
}

const server = createServer(async (_request, response) => {
  try {
    const { render } = vite
      ? await vite.ssrLoadModule("/src/entry-server.ts")
      : await import("./dist/server/entry-server.js");
    response.end(await render());
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});
server.on("close", () => vite?.close());
server.listen(3000);
```

```sh
npx tsc --noEmit --runExternalCode
node server.mjs
```

Visit `http://localhost:3000`. Edit the greeting in `src/main.go` and
refresh the page. Stop the dev server before running the production build.

```sh
npx vite build --ssr src/entry-server.ts --outDir dist/server
node server.mjs --production
```

Build ESM output on the same OS and CPU architecture as the target.
Deploy `server.mjs`, your package manifest and lockfile, and all of
`dist/server/` including `go/mapper.node` and the worker executables.
Preserve executable permissions and install production dependencies with
`npm ci --omit=dev`. The deployed server runs without Vite or a Go toolchain.

## Build for production

Build on the same OS and CPU architecture as your deployment target.
On Linux, build on the oldest distribution you support so the worker
can use the target's version of glibc. Before building, decide
[which Go packages should share a worker](workers.md#worker-configuration).
Development uses a worker per package, while production shares one by default.

- **[TypeScript](#typescript)** emits JavaScript with the config above.
- **[SWC](#swc)** keeps TypeScript for type checking while SWC emits JavaScript.
- **[esbuild](#esbuild)** bundles the app and writes the worker alongside it.

### TypeScript

Compile the TypeScript files first. Then run `go-mapper build` to find
the Go imports in the emitted JavaScript and build the workers. Start
Node with `go-content-mapper/prebuilt` to use those workers.

```sh
npx tsc --runExternalCode
npx go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

### SWC

Use TypeScript to check types and SWC to emit ESM. Keep relative Go
imports intact so `go-mapper build` can find them. Run
`npm install -D @swc/cli @swc/core` and save this as `.swcrc`.

```json
{
  "module": { "type": "es6", "resolveFully": true },
  "jsc": { "parser": { "syntax": "typescript" }, "target": "es2022" }
}
```

```sh
npx tsc --noEmit --runExternalCode
npx swc src -d dist --strip-leading-paths
npx go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

### Output and deployment

With TypeScript or SWC, `go-mapper build` writes workers and bindings under
`dist/.go/`. It follows relative imports and re-exports in the emitted
JavaScript. For dynamic imports, use a literal path such as
`import("./main.go")`. The build cannot discover a path computed at runtime.

If your layout differs from the example, adjust the build command.

- Use `--project` to select a tsconfig file.
- Use `--out-dir` to point to the emitted JavaScript. The default is the
  tsconfig's `outDir`, or `dist` if unset.
- Use `--root-dir` to identify the source directory that corresponds to
  the output directory. For example, `--root-dir src --out-dir dist`
  pairs `src/main.ts` with `dist/main.js`.

If the build reports `Ambiguous sources`, specify `--root-dir` so each
output file matches only one source file. For the layout above, run
`npx go-mapper build --root-dir src`.

Ship `package.json`, the production dependencies (including
`go-content-mapper`) and the entire output directory. Preserve executable
permissions and include the hidden `dist/.go/` directory. The
[example Dockerfile](../template/basic/Dockerfile) shows how to leave
the Go toolchain in the build stage.

Start the deployed app with `node --import go-content-mapper/prebuilt dist/main.js`.
If you omit `--strip-leading-paths` in the SWC example, use
`dist/src/main.js` as the entry point instead.

If Node reports `No prebuilt Go binding`, check that `dist/.go/manifest.json`
and `dist/.go/register.mjs` are present. Keep JavaScript files in their
original locations relative to `dist/.go/`. A nested `package.json` between
an importing file and the output root stops Node from finding the bindings.

### esbuild

The esbuild plugin builds the Go workers during bundling. You can run
the resulting bundle directly with Node. Install `esbuild` with
`npm install -D esbuild@0.28.2` and save this as `build.mjs` in the project root.

```js
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

await build({
  entryPoints: ["src/main.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  plugins: [goModulePlugin()],
});
```

```sh
npx tsc --noEmit --runExternalCode
node build.mjs
node dist/main.mjs
```

Deploy the entire `dist/` directory. Keep `mapper.node` in the same directory
as each worker executable. If you mark dependencies as external, install
them on the target too.

Keep Go imports in source files on disk. The plugin uses esbuild's
resolvers for aliases and external modules, but its scan cannot see
imports generated in virtual modules or by custom loaders.
