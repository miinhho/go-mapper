# Node ESM applications

## Set up a project

Use Node.js 24.13.1 or later, Go with cgo enabled and a C compiler.
The target platforms are Linux x64 (glibc), macOS arm64 and Windows x64.
Build on the same OS and architecture as your deployment.

[Build the mapper from a checkout](../CONTRIBUTING.md).
Switch to your application directory. If you're starting with an empty
directory, run `npm init -y`. Replace the path below with the absolute path
to the built package. The `install-links` setting lets npm install its
dependencies in your project.

```sh
npm config set install-links=true --location=project
npm install /absolute/path/to/go-mapper/bazel-bin/packages/go-content-mapper/pkg
npm install --save-dev typescript@7.1.1-rc @types/node@24
npm pkg set type=module
```

Use your existing Go module or run `go mod init example.com/app` at the
project root. Copy [the example](../README.md) into `src/math/math.go` and
`src/main.ts`. The path in `import { Add } from "./math/math.go"` selects
the Go package, so `Add` can use helpers in other files in `src/math/`.
Put unrelated packages in separate directories.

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

TypeScript runs the mapper to read Go signatures. Only use
`--runExternalCode` with packages you trust. Node loads the implementation
through `go-content-mapper/register` and builds the worker on first use.

```sh
npx tsc --noEmit --runExternalCode
node --watch --import go-content-mapper/register src/main.ts
```

The example prints `30`. Press Ctrl+C to stop watching.

## Build for production

Choose one build path. All three compile the Go code ahead of time so the
machine running the app can start it without a Go toolchain.

- **[TypeScript](#typescript)** emits JavaScript with the config above.
- **[SWC](#swc)** keeps TypeScript for type checking while SWC emits JavaScript.
- **[esbuild](#esbuild)** bundles the app and writes the worker alongside it.

### TypeScript

```sh
npx tsc --runExternalCode
npx go-mapper build
node --import go-content-mapper/prebuilt dist/main.js
```

### SWC

SWC can emit ESM with TypeScript configured for type checking only. Keep
relative Go imports intact and use a layout that mirrors the source tree.
Run `npm install -D @swc/cli @swc/core` and save the following as `.swcrc`.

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

For TypeScript and SWC, run `go-mapper build` **after** emitting JavaScript.
It finds relative static imports, re-exports and literal dynamic imports
such as `import("./math/math.go")` and writes the workers and bindings
under `dist/.go/`. A path computed at runtime cannot be discovered.

Use `--project` to select a tsconfig,
`--out-dir` to override its output directory (default `dist`), and
`--root-dir` to specify which source directory corresponds to that output.
For SWC retaining the `src` prefix, the entry is `dist/src/main.js`.

Ship `package.json`, the production dependencies (including
`go-content-mapper`) and the entire output directory. Check that your
copy command includes the hidden `dist/.go/` directory and preserves
executable permissions. Start the deployed app with
`node --import go-content-mapper/prebuilt dist/main.js`.

If Node reports `No prebuilt Go binding`, check that `dist/.go/register.mjs`
is present and that the JavaScript files are still in their original
locations relative to it. A nested `package.json` between an importer and
the registration also stops the lookup.

### esbuild

Run `npm install -D esbuild@0.28.2` and save this as `build.mjs` in the
project root. The plugin builds the workers as part of the bundle.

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

Ship all of `dist/`, keeping the worker executables, Node addon and shared
library alongside the JavaScript. The bundled example runs directly with
Node. If you mark dependencies as external, install them on the target too.

Keep Go imports in source files on disk. The plugin uses esbuild's
resolvers for aliases and external modules, but its scan cannot see
imports generated in virtual modules or by custom loaders.
