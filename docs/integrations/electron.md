# Call Go from an Electron app

Import Go in the **main process**. Use the mapper plugin for the tool
that builds that process, even if the renderer uses a different bundler.
Keep the renderer and preload separate from the main bundle.

| Main process build                                    | Where to add the plugin                     |
| ----------------------------------------------------- | ------------------------------------------- |
| [electron-vite](#electron-vite)                       | `main.plugins` in `electron.vite.config.ts` |
| [Vite](#vite)                                         | The Node SSR build for the main entry       |
| [Electron Forge with Vite](#electron-forge-with-vite) | The Vite config for the `main` target       |
| [esbuild](#esbuild)                                   | The Node ESM build for the main entry       |

If you use [Electron Packager or electron-builder](#package-the-app) with
ASAR, choose where to put the worker before building for distribution.

## Connect the renderer to Go

[Install the mapper](../getting-started.md#add-the-mapper-to-your-project)
and add `contentMappers` to the TypeScript config for the main process.
Keep the Go import out of the renderer and preload bundles.

In the [main process](../../examples/electron/src/main.ts), check that
the request came from the window and page you loaded. Replace
`ticketWindow` with your current `BrowserWindow` reference and set `page` to
the address you pass to `loadURL()`.
Register the handler once when the app is ready.

```ts
import { ipcMain } from "electron";
import { NextTicket } from "./tickets.go";

const page = new URL("app://tickets/index.html").href;
ipcMain.handle("tickets:next", (event) => {
  const frame = event.senderFrame;
  if (!ticketWindow || frame !== ticketWindow.webContents.mainFrame || frame.url !== page) {
    throw new Error("Unexpected ticket request");
  }
  return NextTicket();
});
```

Keep context isolation and sandboxing enabled and Node integration disabled.
Expose only the operation through [the preload script](../../examples/electron/src/preload.ts).
The [renderer](../../examples/electron/src/renderer/renderer.tsx) calls
`await window.tickets.next()`. Both sides use the same
[TypeScript interface](../../examples/electron/src/api.ts).

## Build the main process

Use [ESM for the main entry](https://www.electronjs.org/docs/latest/tutorial/esm).
Set `main` in the app's `package.json` to the emitted file.
Use a `.mjs` extension or set `"type": "module"` for `.js`.
Keep any dependencies left external by the build in the packaged app.

### electron-vite

Add the [Vite plugin](vite.md) to the `main` section of
[`electron.vite.config.ts`](https://electron-vite.org/config/).
This configuration uses `src/main.ts`. Keep your own entry path and
merge the plugin into your existing main plugins.

```ts
import { defineConfig } from "electron-vite";
import { goModulePlugin } from "go-content-mapper/vite";

export default defineConfig({
  main: {
    plugins: goModulePlugin(),
    build: { rollupOptions: { input: "src/main.ts", output: { format: "es" } } },
  },
});
```

Run `npx electron-vite build`. With this entry and a module package,
point `main` at `out/main/main.js`. Keep `out/main/go/` beside it.
If your build emits `.mjs`, use that filename here and in the ASAR
import below.

Changing the package type can also [change the preload format](https://electron-vite.org/guide/dev#esm-support-in-electron).
Keep the sandboxed preload bundled as CommonJS and point
`webPreferences.preload` at the emitted file.

### Vite

Build the main entry separately from the browser entry. Use Vite's
[Node SSR build](vite.md) even if the app never renders HTML on the
server. A normal client build rejects Go imports.

```ts
// vite.main.config.ts
import { defineConfig } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

export default defineConfig({
  plugins: [goModulePlugin()],
  ssr: { external: ["electron"], noExternal: ["@bufbuild/protobuf"] },
  build: { rolldownOptions: { output: { entryFileNames: "main.mjs" } } },
});
```

```sh
npx vite build --config vite.main.config.ts --ssr src/main.ts --outDir dist/main
```

With `dist/` as the app root, set `"main": "main/main.mjs"` in
`dist/package.json`. Electron supplies the `electron` module at runtime. Bundling
`@bufbuild/protobuf` keeps the mapper's serialization code with the main
entry when you ship the output without `node_modules`.

### Electron Forge with Vite

In the [Forge Vite plugin](https://www.electronforge.io/config/plugins/vite),
find the `build` entry with `target: "main"`. Point its `config` at
`vite.main.config.mts`. Forge 8.1 defaults to CommonJS for the main
bundle. Override the library output to emit ESM, using the same entry
path as your Forge config.

```ts
// vite.main.config.mts
import { goModulePlugin } from "go-content-mapper/vite";

export default {
  plugins: [goModulePlugin()],
  build: {
    lib: { entry: "src/main.ts", formats: ["es"], fileName: () => "main.mjs" },
  },
};
```

Set `"main": ".vite/build/main.mjs"` in `package.json`. Check your Forge
config for [`OnlyLoadAppFromAsar`](https://www.electronjs.org/docs/latest/tutorial/fuses#onlyloadappfromasar).
With this fuse enabled, Electron won't launch an unpacked app. If your
app requires the main JavaScript inside ASAR, use the
[esbuild layout](#asar-with-esbuild) for the main process.

If you already ship without ASAR, keep `packagerConfig.asar` set to
`false` and run `npx electron-forge package`. Keep `.vite/build/go/` in the app.

### esbuild

For an [esbuild](esbuild.md) main bundle at `dist/main.js` with `dist/`
as the app root, use these [main build options](../../examples/electron/build.ts).
Set `"type": "module"` and `"main": "main.js"` in `dist/package.json`.
Pass `--packaged` to this script only for the ASAR layout below.

```ts
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

await build({
  entryPoints: ["src/main.ts"],
  outdir: "dist",
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["electron"],
  assetNames: "go/[name]-[hash]",
  publicPath: process.argv.includes("--packaged") ? "../app.asar.unpacked" : undefined,
  plugins: [goModulePlugin()],
});
```

## Package the app

Electron can load JavaScript inside `app.asar`, but the OS needs a real
file to [start the Go worker](https://www.electronjs.org/docs/latest/tutorial/asar-archives).
Build on the OS and CPU architecture you plan to ship. Keep `mapper.node`
beside the worker. On Unix, copy the entire packaged app with `cp -a` to
preserve the worker's execute permissions.

### Without ASAR

Keep the main bundle and its `go/` directory together. Omit `--asar` in
Electron Packager or set `asar: false` in electron-builder. Leave esbuild's
`publicPath` unset.

### ASAR with electron-vite or Vite

Vite resolves the worker relative to the JavaScript file that imports Go.
Unpacking only `go/` leaves that file looking inside `app.asar`. To keep
the relative paths intact, load the entire main bundle from disk.
This puts the main JavaScript outside the [ASAR integrity check](https://www.electronjs.org/docs/latest/tutorial/asar-integrity).
If it must stay in the archive, use the [esbuild layout](#asar-with-esbuild).

In a **packaging copy** of your app, set `"main": "bootstrap.mjs"` in
the app's `package.json`. Create `bootstrap.mjs` beside it. Use the single
import for your layout and unpack the matching directory.

| Build                         | Contents of `bootstrap.mjs`                       | Electron Packager            | electron-builder 26.18 with `asar: true` |
| ----------------------------- | ------------------------------------------------- | ---------------------------- | ---------------------------------------- |
| electron-vite                 | `import "../app.asar.unpacked/out/main/main.js";` | `--asar.unpack-dir=out/main` | `asarUnpack: ["out/main/**"]`            |
| Vite with `dist/` as app root | `import "../app.asar.unpacked/main/main.mjs";`    | `--asar.unpack-dir=main`     | `asarUnpack: ["main/**"]`                |

For electron-vite, include `{"type":"module"}` in `out/main/package.json`
so the unpacked `.js` files still load as ESM. For Vite, set `main` in
`dist/package.json` to `bootstrap.mjs` and package `dist/` directly
(`directories.app: "dist"` in electron-builder).

The unpacked main bundle can't resolve packages installed only inside
`app.asar/node_modules`. Ship external dependencies alongside it or
[bundle individual JavaScript dependencies](https://electron-vite.org/guide/dependency-handling)
using `main.build.externalizeDeps.exclude` in electron-vite.

If your preload or renderer stays in the archive, resolve its path from
`app.getAppPath()` because `import.meta.dirname` now points outside it.

### ASAR with esbuild

In development, `main.js` loads the worker from `dist/go/`. In the
packaged app, `main.js` is at the root of `app.asar` and looks for
`../app.asar.unpacked/go/`. Adjust the relative path if you put the main
bundle in a subdirectory. [esbuild's publicPath](https://esbuild.github.io/api/#public-path)
applies to every file-loader asset in that build. Keep the renderer build separate.

Configure your packager to unpack the entire `go/` directory.

- **Electron Packager** — pass `--asar.unpack-dir=go` when packaging `dist/`.
- **electron-builder 26.18** — set `directories.app` to `"dist"`, enable
  `asar` and set `asarUnpack` to `["go/**"]`.

### Check the packaged app

Launch a copy outside your project and call a Go function. If you get
`spawn ENOENT`, compare the path in the error with the installed worker.
A path inside `app.asar` means the main bundle still points into the
archive. Check that the worker and `mapper.node` are together in the
unpacked directory and that the worker is executable.
