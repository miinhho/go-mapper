# Call Go from Nuxt on Node.js

Use Nuxt 4.7.1 with Vite and Nitro 2's Node server preset. Start in the
Nuxt project root with the [development toolchain](../getting-started.md)
and a Go module. Build and [install the local mapper](../../CONTRIBUTING.md#build-from-a-linux-checkout).

Add the module to `nuxt.config.ts`. If you already added `goModulePlugin()`
to `vite.plugins`, remove it. The Nuxt module configures both Vite SSR
and Nitro, which builds the API routes and the final server.

```ts
export default defineNuxtConfig({
  modules: ["go-content-mapper/nuxt"],
});
```

## Call Go from an API route or during SSR

Save this function in `server/products.go`.

```go
package products

func CatalogLabel() string { return "Go menu" }
```

To let the browser request the label, add `server/api/products.get.ts`.

```ts
import { CatalogLabel } from "../products.go";

export default defineEventHandler(() => CatalogLabel());
```

To use the label while rendering a page, add `app/plugins/catalog.server.ts`.
The `.server.ts` suffix keeps the Go import out of the browser bundle.

```ts
import { CatalogLabel } from "../../server/products.go";

export default defineNuxtPlugin(async () => {
  const label = useState("catalog-label", () => "");
  label.value = await CatalogLabel();
});
```

Read `useState<string>("catalog-label")` in your page to share the value
with the browser during hydration. Keep Go imports in server-only files.

Run `npx nuxt dev` from the project root. Visit `/api/products` or load the
page, change the label in Go, then refresh to see the new value.

## Deploy on Node.js

Run `npx nuxt build --preset node-server` on the [target platform](../deployment.md).
Copy the entire `.output/` directory, preserving execute permissions on
the workers in `.output/server/go/`. Keep that directory and its native
addon private. Only `.output/public/` belongs on a static file server.

Start the deployed app with `node .output/server/index.mjs`. The server
needs neither Go nor the original project files.
