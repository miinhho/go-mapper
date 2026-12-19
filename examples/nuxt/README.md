# Search a Go catalog with Nuxt

Copy this directory into a new folder. Use Node.js 24.15.0 or later, Go 1.26
or later and a [C compiler for cgo](../../docs/getting-started.md#install-a-c-compiler).
Keep npm's optional dependencies enabled so the mapper can install its
native package.

```sh
npm install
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
