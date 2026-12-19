# Calculate shipping with Rspack or Rsbuild

Copy this directory outside the repository. Use Node.js 24.13.1 or later,
Go 1.26 or later and a [C compiler](../../docs/getting-started.md#install-a-c-compiler).
[Install the mapper archives](../../docs/integrations/rspack.md#install-the-plugin)
in the copy. This also installs the other dependencies in package.json.

## Run the server

Run `npm run dev:rspack` or `npm run dev:rsbuild`. Both write to the same
`dist/`, so use one at a time. After the first build, run `npm start` in
another terminal.

Open [a $35 cart](http://localhost:3000/?subtotal=35). The [server](src/server.ts)
calls [ShippingCost](src/shipping.go) and returns a $5 fee and a $40 total.
Try [a $50 cart](http://localhost:3000/?subtotal=50) for free shipping.

Change `FlatRate` in [rates.go](rates/rates.go) to `3`. After the rebuild,
reload the $35 cart to see a $38 total. Edit TypeScript or change the Go
function signature, then restart `npm start` to load the new bundle.

## Build for production

Stop both commands. Run `npm run build:rspack` or `npm run build:rsbuild`,
then `npm start`. Each build checks the TypeScript and Go types and replaces
the contents of `dist/`. [Deploy the whole directory](../../docs/integrations/rspack.md#deploy-the-node-server)
to run the server without Go.
