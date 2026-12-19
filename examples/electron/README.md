# Issue tickets with Go, Electron and React

This example builds the main process with esbuild. If your app already uses
Vite or electron-vite, follow the [Electron guide](https://github.com/miinhho/go-mapper/blob/main/docs/integrations/electron.md).

Copy this directory to a new folder. Use Node.js 24.13.1 or later, Go 1.26
or later and a [C compiler for cgo](https://github.com/miinhho/go-mapper/blob/main/docs/getting-started.md#install-a-c-compiler).
Keep npm’s optional dependencies enabled for the native mapper package.

```sh
npm install
npm run check
npm run dev
```

Click **Take a ticket** twice. You should see `A001` and then `A002`.
The [React renderer](src/renderer/renderer.tsx) calls `window.tickets.next()`
through the [preload script](src/preload.ts). Only the [main process](src/main.ts)
imports `NextTicket` from [tickets.go](src/tickets.go).

Quit the app (Command-Q on macOS) and rerun `npm run dev` after editing the code.

## Package the app

Build on the OS and architecture you plan to ship.

```sh
npm run package
```

Copy the entire `out/Tickets-<platform>-<arch>/` folder outside the project
and launch the app. On Windows x64, run `Tickets.exe`. You can issue tickets
without Go or the project sources.

The [build script](build.ts) changes the worker path only for ASAR packaging.
