# Fastify CSV service

Fastify accepts up to 64 KiB of UTF-8 CSV per request. The route calls
`Analyze` from [parser.go](src/csv/parser.go) once per request. Go reads the
first record as column names and counts the remaining records, including
records containing quoted newlines.

From the repository root, build the local package and install the example.

```sh
bazel build //packages/go-content-mapper:pkg
cd examples/fastify
npm ci
npm run dev
```

In a second terminal, open `examples/fastify` and send the sample file.

```sh
curl -H 'Content-Type: text/csv' --data-binary "@sample.csv" http://127.0.0.1:3000/analyze
```

The first request compiles the Go worker. The response excludes the header from the row count.

```json
{ "columns": ["city", "country"], "rows": 2 }
```

Missing headers, malformed quotes and inconsistent record widths return HTTP 400.
Stop the development server before starting the compiled version on the same port.
To choose another port, set `PORT`.

```sh
go test ./...
npm run check
npm run build
npm start
```

The production entry uses the prebuilt worker. Keep `dist/.go/` with the rest of
`dist/` and install the production dependencies for the application.
