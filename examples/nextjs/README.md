# Search a Go catalog with Next.js

Use the [local build toolchain](../../CONTRIBUTING.md#build-from-a-linux-checkout).
From the repository root, build the mapper and install it into this example:

```sh
bazel build //:pkg
cd examples/nextjs
npm install --install-links
npm run dev
```

Open the local URL. The [Server Component](app/page.tsx) calls Go to load
the menu. Submit `latte` for two matches or `zzz` for an empty result.
The [Server Action](app/actions.ts) runs the search. The client imports
only the Go `Product` type. Visit `/api/products?query=matcha` to try the
same search through a [Route Handler](app/api/products/route.ts).

Change the JSON tag for `Name` in [products.go](catalog/products.go)
to `json:"title"` and run `npm run check`. TypeScript flags the reference
to `product.name`. Restore the tag before building.

```sh
npm run build
npm start
```

To try a standalone build, stop the server and run
`NEXT_STANDALONE=1 npm run build`, then `node .next/standalone/server.js`.
See [Next.js integration](../../docs/integrations/next.md) for adding Go
to an existing app and deploying without the Go toolchain.
