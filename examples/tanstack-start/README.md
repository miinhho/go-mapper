# Search a Go catalog with TanStack Start

Copy this directory into a new folder. Use Node.js 24.13.1 or later, Go 1.26
or later and a [C compiler for cgo](../../docs/getting-started.md#install-a-c-compiler).
Keep npm's optional dependencies enabled so the mapper can install its
native package.

```sh
npm install
npm run check
npm run dev
```

Open the URL printed by Vite. The server renders all three drinks. Search
for `latte` to see two matches, try `zzz` for the empty state, then clear the
search to return to the original menu.

## Follow the types from Go to React

The [page route](src/routes/index.tsx) loads the menu with `getProducts()`
and uses TanStack Query to call `searchProducts` as you type. Both
[server functions](src/products.functions.ts) call Go on the server, even
when the browser runs the loader or starts a search.

[ProductList](src/components/ProductList.tsx) imports `Product` directly from
[products.go](src/products.go) and types its `products` prop as `Product[]`.
Vite removes the `import type` statement from the browser bundle.

Change `json:"name"` to `json:"title"` in the Go struct
and run `npm run check` again. TypeScript flags `product.name` in the React
component. Restore the tag before building.

## Preview the production build

```sh
npm run build
npm run preview
```

Try the same searches at the preview URL. The Vite plugin builds the Go
worker for Node SSR. Keep `dist/server/` private, including its `go/` directory.
Only `dist/client/` contains public assets.
