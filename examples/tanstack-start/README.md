# Search a Go catalog with TanStack Start

Copy this directory into a new folder. Use Node.js 24.13.1 or later, Go 1.26
or later with cgo enabled, and a C compiler. Keep npm's optional dependencies
enabled so the mapper can install its native package.

```sh
npm install
npm run dev
```

Open the URL printed by Vite. The server renders all three drinks. Search
for `latte` to see two matches, try `zzz` for the empty state, then clear the
search to return to the original menu.

## Follow the types from Go to React

In [the page route](src/routes/index.tsx), the loader calls a server function
for the initial menu. TanStack Query calls another server function as you type.
Keep Go calls inside the server handlers because the loader can also run in
the browser.

The list handler uses `() => GetProducts()` because mapper 0.1.1 rejects the
context argument supplied by TanStack Start. With a mapper build that includes
[#277](https://github.com/miinhho/go-mapper/issues/277), you can also use
`.handler(GetProducts)`.

Run `npm run check` in another terminal after starting Vite or building once.
Both generate `src/routeTree.gen.ts`. To see the type check in action, change
`json:"name"` to `json:"title"` in [products.go](src/products.go) and run
the check again. TypeScript flags `product.name` in the React component.
Restore the tag before building.

## Preview the production build

```sh
npm run build
npm run preview
```

Try the same searches at the preview URL. The Vite plugin builds the Go
worker for Node SSR. Keep `dist/server/` private, including its `go/` directory.
Only `dist/client/` contains public assets.
