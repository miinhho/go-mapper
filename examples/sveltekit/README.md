# Search a Go catalog with SvelteKit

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

## Follow the types from Go to Svelte

The [search form](src/routes/+page.svelte) puts the query in the URL.
Open `/?q=latte` in a new tab to render the filtered menu on the server.
The [server load function](src/routes/+page.server.ts) reads `q` and calls
`SearchProducts` from [products.go](src/lib/server/products.go).

SvelteKit infers `PageProps` from the load result. Keep both content mappers
in [tsconfig.json](tsconfig.json) so `svelte-check` can check the Go import
and the fields used in the Svelte template.

Change `json:"name"` to `json:"title"` in the Go struct and run
`npm run check`. The checker flags `product.name` in `+page.svelte`.
Restore the tag before building.

## Run the production server

```sh
npm run build
npm start
```

Open http://localhost:3000 and repeat the searches. Keep `build/server/`
private, including the Go worker and `mapper.node` in `build/server/go/`.
Only `build/client/` contains public assets.
