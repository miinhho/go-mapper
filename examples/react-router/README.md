# Search a Go catalog with React Router Framework Mode

Copy this directory into a new folder. Use Node.js 24.13.1 or later, Go 1.26
or later and a [C compiler for cgo](../../docs/getting-started.md#install-a-c-compiler).
Keep npm's optional dependencies enabled so the mapper can install its
native package.

```sh
npm install
npm run check
npm run dev
```

Open the URL printed by the dev server. The initial HTML contains all three
drinks. Search for `latte` to see two matches, then try `zzz` for the empty
state. Submit an empty search to see the full menu again.

## Follow the types from Go to React

The [menu route](app/routes/menu.tsx) calls `GetProducts` in its loader.
Submitting `<search.Form>` calls the route action, which passes the search
term to `SearchProducts` in [products.go](app/products.go). Both Go calls
run on the server. The fetcher updates the results without navigating.

React Router generates `Route.ComponentProps` from the route exports.
`useFetcher<typeof action>()` infers the search result, and
[ProductList](app/components/ProductList.tsx) imports its `Product` type
directly from Go.

Change `json:"name"` to `json:"title"` in the Go struct and run
`npm run check`. The checker flags `product.name` in `ProductList.tsx`.
Restore the tag before building.

## Run the production server

```sh
npm run build
npm start
```

Open http://localhost:3000 and repeat the searches. Keep `build/server/`
private, including the Go worker and `mapper.node` in `build/server/go/`.
Only `build/client/` contains public assets.
