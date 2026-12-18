# Run Go imports directly in Node.js

Use `go-content-mapper/register` during development. It lets Node load
`.go` files and build a worker on the first call. You don't need to emit
JavaScript or run `go-mapper build` first.

## Set up a project

[Add the mapper to your ESM project](getting-started.md) or use the
greeting example there. The commands below assume `src/main.ts` imports
`Greet` from `src/main.go`.

## Check types and run locally

Run these commands from the directory containing `tsconfig.json`:

```sh
npx tsc --noEmit --runExternalCode
node --watch --import go-content-mapper/register src/main.ts
```

Change the `console.log` line in `src/main.ts` and save. Node runs the
script again. Press Ctrl+C to stop watching. Node doesn't check types;
rerun the first command after changing your calls.

## Try a Go edit without restarting Node

Save this as `src/server.ts` beside the starter's `main.go`:

```ts
import { createServer } from "node:http";
import { Greet } from "./main.go";

createServer(async (_request, response) => {
  try {
    response.end(await Greet());
  } catch (error) {
    console.error(error);
    response.writeHead(500).end("Could not load the greeting");
  }
}).listen(3000);
```

Start the server without `--watch`:

```sh
node --import go-content-mapper/register src/server.ts
```

Open [localhost:3000](http://localhost:3000), change the text returned by
`Greet` in `src/main.go` and refresh. The mapper rebuilds the Go worker
without restarting your HTTP server. Restart Node for changes to
[imported constants](development.md#constants-and-exports) or
[project settings](development.md#project-settings).

## Build for production

Build ahead of time so your server doesn't need a Go compiler. With
[TypeScript](integrations/typescript.md) or [SWC](integrations/swc.md),
follow the guide for your compiler and start the HTTP example with
`node --import go-content-mapper/prebuilt dist/server.js` instead of
running `dist/main.js`. To [bundle with esbuild](integrations/esbuild.md),
set `entryPoints` to `["src/server.ts"]` and run `node dist/server.mjs`.
See [what to deploy](deployment.md) before copying files to your server.
