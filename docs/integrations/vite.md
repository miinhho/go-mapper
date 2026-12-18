# Import Go in Vite SSR

Use `goModulePlugin()` in a Vite app that renders on Node.js. It handles
`.go` imports in Vite's `ssr` environment only. A browser or web worker
can't call Go through this plugin.

Use Vite 8.4.2 or a later 8.x release. Install the mapper and add the
plugin to `vite.config.ts` alongside your existing plugins.

```sh
npm install "go-content-mapper@^0.1.1"
```

```ts
import { defineConfig } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

export default defineConfig({ plugins: [goModulePlugin()] });
```

Vite doesn't check types. Follow the [TypeScript setup](../getting-started.md#add-the-mapper-to-your-project)
for the config that includes your server code. If that's `tsconfig.server.json`,
run `npx tsc -p tsconfig.server.json --noEmit --runExternalCode`.

## Keep Go imports on the server

For example, suppose your app displays a greeting on the server and again
in the browser. Call [the Go function](../getting-started.md#try-the-greeting-in-a-new-project)
in the server entry and pass its result through your app's usual page data:

```ts
// src/entry-server.ts
import { Greet } from "./main.go";

export async function loadPageData() {
  return { greeting: await Greet() };
}
```

Have your existing browser entry read `greeting` from the page data.
For example, both entries can import a formatting helper, but only the
server imports the Go file:

```text
src/entry-server.ts → ./main.go, ./format.ts
src/entry-client.ts → ./format.ts
```

If Vite reports `Go imports require Vite Node SSR`, trace the browser's
imports. Remove any `.go` imports or re-exports from browser and shared
modules. Import Go only in server code and pass the result to the browser.

## Pick up edits in development

If you run your own Vite dev server, load the SSR entry inside the request
handler rather than caching the imported function at startup:

```ts
const { loadPageData } = await vite.ssrLoadModule("/src/entry-server.ts");
const data = await loadPageData();
```

Edit `Greet` and refresh the page. Vite reloads the affected modules after
changes to Go functions, constants and local Go dependencies. If a Go import
fails, fix the source and refresh again. [Project settings](../development.md#project-settings)
need a server restart.

## Build and deploy both entries

Keep your app's client and SSR builds separate. For example, with
`index.html` loading `src/entry-client.ts` and an ESM server entry:

```sh
npx vite build --outDir dist/client
npx vite build --ssr src/entry-server.ts --outDir dist/server
```

The SSR build compiles the Go workers. You don't need `go-mapper build`
or a Node preload. Build on the [target platform](../deployment.md) and
ship the entire `dist/server/` directory, including `go/mapper.node` and
the `go/worker-*` executables. Preserve their paths and execute permissions.
Use `dist/client/index.html` as the SSR template so it references the
built browser scripts. Serve the client assets as static files, but route
page requests through your server. Keep `dist/server/` private.

Deploy your Node server, `package.json` and `package-lock.json` too. Keep
`go-content-mapper` and any packages your SSR build leaves external in
`dependencies`. Instead of calling `vite.ssrLoadModule()` in production,
import the file Vite emitted, for example `./dist/server/entry-server.js`
in a package with `"type": "module"`. If your Node server is `server.mjs`,
start it from the deployment directory:

```sh
npm ci --omit=dev
node server.mjs
```

Use your app's actual start command if it differs. The built SSR entry
exports functions; it doesn't start an HTTP server by itself.
