# Serve a Go catalog with Fastify

Copy this directory into a new folder. Use Node.js 24.13.1 or later, Go 1.26
or later with cgo enabled, and a C compiler. Keep npm's optional dependencies
enabled so the mapper can install its native package.

```sh
npm install
npm run check
npm run dev
```

Open [the menu](http://localhost:3000/products) or try these requests in a
second terminal.

```sh
curl http://localhost:3000/products
curl http://localhost:3000/products/latte
curl -i http://localhost:3000/products/missing
```

The first request returns three drinks. The second returns
`{"id":"latte","name":"Café Latte","cents":450}`. The last returns HTTP 404
because Go returned a nil pointer, which the handler receives as `null`.

[The routes](src/main.ts) pass only the arguments declared in
[products.go](src/products.go). Fastify supplies a request and reply to
every handler, so the list route calls `() => GetProducts()` with mapper
0.1.1. With a mapper build that includes
[#277](https://github.com/miinhho/go-mapper/issues/277), you can also write
`app.get("/products", GetProducts)`.

## Run the production build

Stop the development server, then run the same requests after starting the build.

```sh
npm run build
npm start
```

TypeScript emits the JavaScript and `go-mapper build` compiles the Go worker.
Keep the entire `dist/` directory, including `dist/.go/`, together with the
production dependencies. The server uses the prebuilt worker and needs no Go compiler.
