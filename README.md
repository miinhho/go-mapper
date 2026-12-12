# Go Content Mapper

Import Go functions into TypeScript and execute them using a native Go worker.
The TypeScript Content Mapper derives declarations from Go source for type
checking and editor navigation. A Node preload handles development imports,
and the build CLI bundles an application alongside its compiled workers.

## Development

Use Node.js 24.13.1 or newer, Go 1.26 or newer, and golangci-lint v2.16.0.
The workspace pins the TypeScript version used by the Content Mapper integration.

```sh
npm ci
npm run verify
```

`npm run verify` runs the same format, lint, build, type-check, and test
steps as CI. Use `npm run format` to apply formatting.

`npm run build` compiles the workspace package and the Go analyzer. The
current build workflow resolves Go packages in this repository's Go module.

## Bundle an application

```sh
npm run build
npm run bundle -- path/to/entry.ts --out-dir dist
node dist/app.mjs
```

The build uses the nearest `tsconfig.json` and requires it to include the entry point.
Pass `--project <tsconfig>` to specify a different project. Use a dedicated
output directory for each application so a rebuild can replace its previous bundle.

Deploy the JavaScript bundle with the worker executables it references. The
target needs Node.js and compatible worker binaries for its OS and
architecture.

## License

[MIT](LICENSE)
