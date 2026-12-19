# Search a Go catalog with Nuxt

Use the [local build toolchain](../../CONTRIBUTING.md#build-from-a-linux-checkout).
On Node.js 24, use 24.15.0 or later. From the repository root, build
the mapper and install it into the example.

```sh
bazel build //:pkg
cd examples/nuxt
npm install --install-links
npm run check
npm run dev
```

Open the URL printed by Nuxt. The initial HTML contains all three drinks.
Search for `latte` to see two matches, then try `zzz` for the empty state.
Submit an empty search to restore the full menu.

## Follow a search from Vue to Go

[The page](app/app.vue) uses `useFetch` to load the menu during SSR.
Submitting the form changes the query and sends a new request from
the browser. Open `/api/products?q=matcha` to see the JSON response.

[The Nitro route](server/api/products.get.ts) passes the search text to
`SearchProducts` in [products.go](catalog/products.go). It returns an
empty array when Go returns a nil slice.

Run `npm run check` to check the route's TypeScript against Go. Try passing
a number to `SearchProducts` and run the check again. Restore the string
argument before building.

## Run the production server

```sh
npm run build
npm start
```

Open http://localhost:3000 and repeat the searches. See the
[Nuxt guide](../../docs/integrations/nuxt.md) to configure an existing app
or deploy the server without Go.
