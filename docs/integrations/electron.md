# Call Go from an Electron app

Import Go in the **main process**. Let the renderer request a specific
operation through a preload script. The [React example](../../examples/electron/)
uses this setup to issue a ticket without giving the renderer access to Node.js.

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

## Package the worker with ASAR

Electron can load JavaScript inside `app.asar`, but the OS needs a real
file to [start the Go worker](https://www.electronjs.org/docs/latest/tutorial/asar-archives).
Build on the OS and CPU architecture you plan to ship. Keep `mapper.node`
beside the worker. On Unix, copy the entire packaged app with `cp -a` to
preserve the worker's execute permissions.

For an [esbuild](esbuild.md) main bundle at `dist/main.js` with `dist/`
as the app root, use these [main build options](../../examples/electron/build.ts).
Set `"type": "module"` and `"main": "main.js"` in `dist/package.json`.
Pass `--packaged` to the build script only when creating the ASAR package.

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

In development, `main.js` loads the worker from `dist/go/`. In the
packaged app, `main.js` is at the root of `app.asar` and looks for
`../app.asar.unpacked/go/`. Adjust the relative path if you put the main
bundle in a subdirectory. [esbuild's publicPath](https://esbuild.github.io/api/#public-path)
applies to every file-loader asset in that build. Keep the renderer build separate.

Configure your packager to unpack the entire `go/` directory.

- **Electron Packager** — pass `--asar.unpack-dir=go` when packaging `dist/`.
- **electron-builder 26.18** — set `directories.app` to `"dist"`, enable
  `asar` and set `asarUnpack` to `["go/**"]`.

If the app works locally but reports `spawn ENOENT` after packaging,
check that `resources/app.asar.unpacked/go/` contains both the executable
and `mapper.node`. Compare the path in the error with the installed file.
A path inside `app.asar` means the main bundle still points into the archive.
