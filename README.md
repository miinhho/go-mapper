# Go Content Mapper

Import Go functions into TypeScript and execute them using a native Go worker.
The TypeScript Content Mapper derives declarations from Go source for type
checking and editor navigation. A Node preload handles development imports,
and the build CLI bundles an application alongside its compiled workers.

## Development

Use Node.js 24.13.1 or newer and Go 1.26 or newer. The workspace pins the
TypeScript version used by the Content Mapper integration.

```sh
npm ci
npm run check
npm test
npm run test:go
```

`npm run build` compiles the workspace package and the Go analyzer. The
current build workflow resolves Go packages in this repository's Go module.

## Bundle an application

```sh
npm run bundle -- path/to/entry.ts --out-dir dist
node dist/app.mjs
```

Deploy the JavaScript bundle with the worker executables it references. The
target needs Node.js and compatible worker binaries for its OS and
architecture.

## License

[MIT](LICENSE)
