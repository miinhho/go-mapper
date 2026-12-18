# Next.js Turbopack PoC

Run these commands from this directory with Node 24.13.1 or later, Go 1.26 with cgo enabled, and a C compiler on `PATH`.

```sh
npm install
npm run setup:poc
npm run dev
```

`setup:poc` installs the branch's loader into the local copy of `go-content-mapper` 0.1.2, which supplies the native runtime for your platform. Run it again after reinstalling dependencies. Open the catalog, submit a product search, or request `/api/products?query=matcha`.

```sh
npm run build
npm start
```

The build script runs TypeScript with `--runExternalCode` before invoking Next.js. The production server still compiles workers from Go source and requires the original Go files and toolchain.
