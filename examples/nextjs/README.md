# Next.js Turbopack PoC

Run these commands from this directory with Node 24.13.1 or later, Go 1.26 with cgo enabled, and a C compiler on `PATH`.

```sh
npm install
npm run setup:poc
npm run dev
```

`setup:poc` overlays the branch's adapter onto the local copy of `go-content-mapper` 0.1.2, which supplies the native runtime for your platform. Run it again after reinstalling dependencies. Open the catalog, submit a product search, or request `/api/products?query=matcha`.

```sh
npm run build
npm start
```

`go-mapper next build` generates Next.js route types and runs TypeScript with `--runExternalCode` before invoking Next.js. After that check passes, `withGoMapper` skips the duplicate Next.js type check in that build process. Running `next build` directly keeps the app's own type-check settings. The production build combines Go packages retained in Turbopack's server output in one worker by default. Use `go-content-mapper.isolate` in `package.json` to give a package its own worker, as described in [Go workers](../../docs/workers.md). The build emits workers, a binding manifest, and `mapper.node` under `.go-mapper/turbopack`. The CLI removes the current build's temporary binding markers from the public static output. The server uses the Go assets from its working directory and only needs Node.js at runtime.

For `next start`, deploy `.next`, `.go-mapper/turbopack`, `package.json`, `next.config.mjs`, and the installed runtime dependencies. Start the server from that deployment directory.

For a standalone deployment, build with `NEXT_STANDALONE=1 npm run build`. `go-mapper next build` includes Go assets and Next.js static assets in `.next/standalone` after Next.js writes the server. Deploy that directory and run `node server.js` from it. Use the same operating system and architecture as the build.

Standalone builds include the current manifest and its workers, even when earlier builds left assets in `.go-mapper/turbopack`. If you deploy the whole directory for `next start`, clear it before a release build to avoid deploying unused files.
