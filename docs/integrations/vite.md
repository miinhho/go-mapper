# Render a Go greeting with Vite and Node.js

Node calls `Greet()` and sends the greeting in the page HTML. The browser loads a separate script that lets you hide and show the greeting without another request.

Start with the ESM project from [Getting started](../getting-started.md). Keep `src/main.go` and the `contentMappers` setting in `tsconfig.json`. The web server will use a new entry instead of `src/main.ts`.

Use `go-content-mapper` 0.1.1 or later for the Vite plugin. Install Express
as a runtime dependency and Vite as a development dependency:

```sh
npm install "go-content-mapper@^0.1.1" express@5
npm install -D "vite@^8.4.2"
```

Register the plugin in `vite.config.ts`:

```ts
import { defineConfig } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

export default defineConfig({ plugins: [goModulePlugin()] });
```

## Keep the Go import on the server

Create `src/entry-server.ts`. Escape the greeting before inserting it into HTML text:

```ts
import { Greet } from "./main.go";

export async function render() {
  const greeting = await Greet();
  return greeting.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
```

Create `index.html` in the project root. The server fills in the comment before sending the page. Vite uses the module script as the browser entry.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Go greeting</title>
  </head>
  <body>
    <h1 id="greeting"><!--greeting--></h1>
    <button type="button">Hide greeting</button>
    <script type="module" src="/client.js"></script>
  </body>
</html>
```

Save `client.js` beside `index.html`:

```js
const greeting = document.querySelector("#greeting");
const button = document.querySelector("button");

button.addEventListener("click", () => {
  greeting.hidden = !greeting.hidden;
  button.textContent = greeting.hidden ? "Show greeting" : "Hide greeting";
});
```

If Vite reports `Go imports require Vite Node SSR`, follow the imports from `client.js`. Even a shared helper that imports `./main.go` brings Go into the browser build. Move that import into the server entry and pass the result to the page instead. The plugin requires Vite's `ssr` environment with the Node target, not a web worker.

## Serve the page during development

Save `server.mjs` in the project root. In development, load the SSR entry **on each request** so Vite can replace it after an edit. In production, serve the built assets and use the HTML that Vite rewrote to reference them.

```js
import { readFile } from "node:fs/promises";
import express from "express";

const app = express();
let vite;
if (process.argv.includes("--production")) {
  app.set("env", "production");
  app.use("/assets", express.static("dist/client/assets"));
} else {
  const { createServer } = await import("vite");
  vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
  });
  app.use(vite.middlewares);
}

app.get("/", async (request, response) => {
  const html = vite
    ? await vite.transformIndexHtml(request.url, await readFile("index.html", "utf8"))
    : await readFile("dist/client/index.html", "utf8");
  const { render } = vite
    ? await vite.ssrLoadModule("/src/entry-server.ts")
    : await import("./dist/server/entry-server.js");
  const greeting = await render();
  response.send(html.replace("<!--greeting-->", () => greeting));
});

const server = app.listen(3000);
server.on("close", () => vite?.close());
```

Vite transforms TypeScript without checking types. Run the mapper-enabled type check separately, then start the server:

```sh
npx tsc --noEmit --runExternalCode
node server.mjs
```

Open [http://localhost:3000](http://localhost:3000). View the page source to see `Hello Go (feat: TypeScript)` inside the heading. Click **Hide greeting**, then **Show greeting** to check the browser script.

Change the return value in `src/main.go`, save and refresh. The new greeting should appear without restarting Node. Vite also reloads affected imports after edits to sibling Go files, constants and local Go dependencies. If an import fails, fix the file named in the terminal and refresh again. Don't cache `render` across development requests. Closing Vite releases its development workers. Restart the server after changing [worker settings](../workers.md) in `package.json`.

## Build and deploy both entries

Stop the development server. Build on the same OS and CPU architecture as the target. On Linux, use a glibc-based build environment no newer than the oldest distribution you support.

```sh
npx tsc --noEmit --runExternalCode
npx vite build --outDir dist/client
npx vite build --ssr src/entry-server.ts --outDir dist/server
```

The first Vite build produces the page template and browser assets. The SSR build compiles the Go workers and includes the native addon. Keep Vite's ESM output and use separate output directories so neither build clears the other's files. You don't need a separate `go-mapper build` step.

Copy these files into a clean deployment directory:

- `server.mjs`, `package.json` and `package-lock.json`
- All of `dist/client/`, including `index.html` and `assets/`
- All of `dist/server/`, including the entry, any additional chunks, `go/mapper.node` and the `go/worker-*` executables. Preserve their relative paths and executable permissions.

Keep `express` and `go-content-mapper` in `dependencies` so npm installs the server and the runtime packages the SSR build leaves external. From the deployment directory, run:

```sh
npm ci --omit=dev
node server.mjs --production
```

Open the same URL and try the button again. Serving `dist/client/` alone would leave the heading empty because only Node calls Go. You can run the deployed app without Vite, TypeScript or a Go toolchain. After changing Go code or worker settings, rebuild the SSR output, deploy it and restart Node. See [Troubleshooting](../troubleshooting.md) if the server cannot load a dependency or start a worker.
