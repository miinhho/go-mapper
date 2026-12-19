# Calculate shipping with Rspack or Rsbuild

Build the same Node.js server with either builder. The [server](src/server.ts)
imports [ShippingCost](src/shipping.go) directly from Go. The Rspack plugin
will be available in the next release of `go-content-mapper`.

## Run the server

Use Node.js 24.13.1 or later, Go 1.26 or later and a C compiler for cgo.
Copy this directory into a new folder. In that folder, install the mapper
and the example dependencies. Keep optional dependencies enabled.

```sh
npm install -D go-content-mapper
```

Run `npm run dev:rspack` or `npm run dev:rsbuild`. Use one watcher at a
time because both write to `dist/`. After the first build, run `npm start`
in another terminal.

Open [a $35 cart](http://localhost:3000/?subtotal=35) to see a $5 shipping
fee and a $40 total. Try [a $50 cart](http://localhost:3000/?subtotal=50)
for free shipping.

Change `FlatRate` in [rates.go](rates/rates.go) to `3`. After the rebuild,
reload the $35 cart to see a $38 total. If you change TypeScript or the
Go function signature, restart the server to load the new bundle.

## Build for production

Stop both commands. Run `npm run build:rspack` or `npm run build:rsbuild`,
then `npm start`. Each build checks types and replaces the contents of
`dist/`. Copy all of `dist/` to a server with the same OS and CPU architecture,
preserving execute permissions. Run `node dist/server.cjs` there without Go.
