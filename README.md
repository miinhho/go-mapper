<p align="center">
  <img src="docs/go-mapper.svg" width="160" height="160" alt="">
</p>

<h1 align="center">Go Content Mapper</h1>

<p align="center">
  <a href="https://github.com/miinhho/go-mapper/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/miinhho/go-mapper/ci.yml?branch=main&amp;logo=github&amp;label=CI" alt="CI status on main"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/node/v/go-content-mapper?logo=nodedotjs&amp;logoColor=white&amp;label=Node.js&amp;color=339933" alt="Required Node.js version"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/npm/dependency-version/go-content-mapper/peer/typescript?logo=typescript&amp;logoColor=white&amp;label=TypeScript&amp;color=3178C6" alt="Required TypeScript version"></a>
  <a href="https://github.com/miinhho/go-mapper/blob/main/LICENSE"><img src="https://img.shields.io/github/license/miinhho/go-mapper?color=blue" alt="License"></a>
</p>

Import Go functions directly into TypeScript with automatic type inference
and native Go execution.

```ts
import { Greet } from "./main.go";

const message = await Greet();
console.log(message);
```

## Try it

Use Linux x64 (glibc), macOS arm64 or Windows x64. Local development
requires Node.js 24.13.1 or later, Go 1.26 or later with cgo support,
and a C compiler. Copy the contents of the
[basic template](template/basic/) into a new directory. From that directory,
install the dependencies, check the types and run the example.

```sh
npm install
npm run check
npm start
```

For a working HTTP API, try the [Fastify example](examples/fastify/).

## Installation

Use a Node.js ESM package (`"type": "module"` in `package.json`).
Install the mapper and the TypeScript version it supports. Keep optional
dependencies enabled so npm can install the native package for your platform.

```sh
npm install go-content-mapper
npm install -D typescript@~7.1.2 @types/node@24
```

Add `contentMappers` alongside `compilerOptions` in the TypeScript config
that covers your Go imports.

```json
{
  "compilerOptions": {
    "module": "NodeNext",
    "target": "ES2024",
    "outDir": "dist",
    "types": ["node"]
  },
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

Use your existing Go module or run `go mod init example.com/app` at the
project root. For a project with source files under `src/`, see
[Getting started](docs/getting-started.md).

## Choose how to run your app

For local development, [run TypeScript directly in Node](docs/node.md)
or [import Go in Vite SSR](docs/integrations/vite.md). Both build Go
workers on demand. Use `npx tsc --noEmit --runExternalCode` to check types
without running the app.

Try [Next.js App Router](examples/nextjs/), [TanStack Start](examples/tanstack-start/) or
[React Router Framework Mode](examples/react-router/) to render Go data
in React and search it from the browser.
The [SvelteKit example](examples/sveltekit/) uses a server load function
to filter the menu by URL query. The [Nuxt example](examples/nuxt/)
uses `useFetch` to call a Nitro route during SSR and from the browser.

For production, start with `tsc` if you don't already have a build tool.
Keep SWC if it emits your JavaScript, use esbuild for a standalone Node
bundle, or build both the page and server with Vite SSR.

| Build with                                                                       | Who builds the Go workers?                      | How to start Node                      |
| -------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------- |
| [TypeScript](docs/integrations/typescript.md) or [SWC](docs/integrations/swc.md) | Run `go-mapper build` after emitting JavaScript | Preload `go-content-mapper/prebuilt`   |
| [esbuild](docs/integrations/esbuild.md)                                          | The esbuild plugin                              | Run the bundle directly                |
| [Vite SSR](docs/integrations/vite.md#build-and-deploy-both-entries)              | The Vite plugin during the server build         | Run your Node server                   |
| [Next.js App Router](docs/integrations/next.md)                                  | Run `go-mapper next build`                      | `next start` or standalone `server.js` |
| [Nuxt and Nitro](docs/integrations/nuxt.md)                                      | The Nuxt module during `nuxt build`             | `node .output/server/index.mjs`        |

See [what to deploy](docs/deployment.md) for the files and dependencies
each path needs.

## Documentation

- [Pass values and handle Go errors](docs/types.md)
- [Pick up Go edits without restarting your server](docs/development.md)
- [Share state across packages or isolate a worker](docs/workers.md)
- [Troubleshoot imports and deployment](docs/troubleshooting.md)
- [Browse all guides](docs/README.md) · [Contribute](CONTRIBUTING.md) · [License](LICENSE)
