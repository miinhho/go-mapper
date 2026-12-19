# Import Go in Nuxt

Use `go-content-mapper/nuxt` with Nuxt 4.7.1, Vite and Nitro 2's Node
server preset. You can call Go in Nitro routes and server-only Nuxt
plugins. For a working app, see the [catalog example](../../examples/nuxt/).

## Configure an existing app

Start in the Nuxt project root with the [development toolchain](../getting-started.md)
and a Go module. On Node.js 24, Nuxt 4.7.1 requires 24.15.0 or later.
[Install the local mapper](../../CONTRIBUTING.md#build-from-a-linux-checkout)
in `dependencies` and run `npm install -D typescript@~7.1.2`.

Add `go-content-mapper/nuxt` to the existing `modules` array in
`nuxt.config.ts`. Remove `goModulePlugin()` from `vite.plugins` if you
added it earlier. The Nuxt module configures both Vite SSR and Nitro,
which builds the API routes and packages the server.

```ts
export default defineNuxtConfig({
  modules: ["go-content-mapper/nuxt"],
});
```

## Choose where to call Go

- For data a page needs on the initial request and after browser
  interactions, import Go in a [Nitro route](../../examples/nuxt/server/api/products.get.ts).
  Call the route with `useFetch` in your page. Nuxt passes the initial
  result to the browser during hydration.
- For data you need when initializing the app on the server, import Go
  in `app/plugins/*.server.ts`. Use `useState` to share the result with
  the browser. The plugin won't run again on client-side navigation.

Keep runtime imports out of Vue components and shared composables.
If the client build reports a Go import, check for shared modules that
re-export Go functions. Move the call into the route or server plugin
and pass only the result to the client.

Run `npx nuxt dev`. After editing Go, request the route again or reload
the page to rerun a server plugin.

## Check Go imports with TypeScript

Keep Nuxt's default project references. The module adds `contentMappers`
to the generated app and server configs. Run `npx nuxt prepare` after
adding the module, then check the project that imports Go.

```sh
# Nitro routes under server/
npx tsc -p .nuxt/tsconfig.server.json --noEmit --runExternalCode

# Server-only plugins under app/
npx tsc -p .nuxt/tsconfig.app.json --noEmit --runExternalCode
```

These commands check TypeScript files. Keep your existing Vue template checks.

## Deploy on Node.js

Run `npx nuxt build --preset node-server` on the [target platform](../deployment.md).
Copy the entire `.output/` directory, preserving execute permissions on
the workers in `.output/server/go/`. Keep that directory and its native
addon private. Only `.output/public/` belongs on a static file server.

Start the deployed app with `node .output/server/index.mjs`. The server
needs neither Go nor the original project files.
