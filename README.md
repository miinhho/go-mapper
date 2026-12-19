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

## 🧩 Framework Examples

[![Next.js App Router](https://img.shields.io/badge/Next.js%20App%20Router-242938?logo=nextdotjs&logoColor=white)](examples/nextjs/)
[![Nuxt](https://img.shields.io/badge/Nuxt-242938?logo=nuxt&logoColor=00DC82)](examples/nuxt/)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-242938?logo=svelte&logoColor=FF633E)](examples/sveltekit/)
[![TanStack Start](https://img.shields.io/badge/TanStack%20Start-242938?logo=tanstack&logoColor=FFBD41)](examples/tanstack-start/)
[![React Router](https://img.shields.io/badge/React%20Router-242938?logo=reactrouter&logoColor=FF6471)](examples/react-router/)
[![Fastify](https://img.shields.io/badge/Fastify-242938?logo=fastify&logoColor=white)](examples/fastify/)
[![Electron](https://img.shields.io/badge/Electron-242938?logo=electron&logoColor=9FEAF9)](examples/electron/)

You can use other frameworks too. If you run Express or another ESM app
directly in Node.js, follow the [Node.js guide](docs/node.md). You don't
need a framework plugin.

## 📦 Bundler Guides

[![Vite](https://img.shields.io/badge/Vite-242938?logo=vite&logoColor=BE99FF)](docs/integrations/vite.md)
[![esbuild](https://img.shields.io/badge/esbuild-242938?logo=esbuild&logoColor=FFCF00)](docs/integrations/esbuild.md)
[![Rspack](https://img.shields.io/badge/Rspack-242938)](docs/integrations/rspack.md)
[![Rsbuild](https://img.shields.io/badge/Rsbuild-242938)](docs/integrations/rspack.md)
[![Turbopack (Next.js)](https://img.shields.io/badge/Turbopack%20%28Next.js%29-242938?logo=turbopack&logoColor=FF648A)](docs/integrations/next.md)

## 🚀 Try it

Local development requires Node.js 24.13.1 or later, Go 1.26 or later
and a [C compiler for cgo](docs/getting-started.md#install-a-c-compiler).

| Platform                | Recommended compiler                          |
| ----------------------- | --------------------------------------------- |
| Linux x64 (glibc 2.28+) | GCC                                           |
| macOS arm64             | Apple Clang from the Xcode Command Line Tools |
| Windows x64             | MinGW-w64 GCC from MSYS2 UCRT64               |

Copy the [basic template](template/basic/) into a new directory. From that directory,
install the dependencies, check the types and run the example.

```sh
npm install
npm run check
npm start
```

## 🛠️ Installation

For [Next.js App Router](docs/integrations/next.md) or [Nuxt](docs/integrations/nuxt.md),
follow the framework guide. The Nuxt module adds `contentMappers` automatically.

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

## ⚙️ Choose how to run your app

For local development, [run TypeScript directly in Node](docs/node.md)
or [import Go in Vite SSR](docs/integrations/vite.md). Both build Go
workers on demand. Use `npx tsc --noEmit --runExternalCode` to check types
without running the app.

For production, start with `tsc` if you don't already have a build tool.
Keep SWC if it emits your JavaScript, use esbuild for a standalone Node
bundle, or build both the page and server with Vite SSR.

| Build with                                                                       | Who builds the Go workers?                      | How to start your app                  |
| -------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------- |
| [TypeScript](docs/integrations/typescript.md) or [SWC](docs/integrations/swc.md) | Run `go-mapper build` after emitting JavaScript | Preload `go-content-mapper/prebuilt`   |
| [esbuild](docs/integrations/esbuild.md)                                          | The esbuild plugin                              | Run the bundle directly                |
| [Rspack or Rsbuild](docs/integrations/rspack.md)                                 | The Rspack plugin in production mode            | Run the bundle directly                |
| [Vite SSR](docs/integrations/vite.md#build-and-deploy-both-entries)              | The Vite plugin during the server build         | Run your Node server                   |
| [Next.js App Router](docs/integrations/next.md)                                  | Run `go-mapper next build`                      | `next start` or standalone `server.js` |
| [Nuxt and Nitro](docs/integrations/nuxt.md)                                      | The Nuxt module during `nuxt build`             | `node .output/server/index.mjs`        |
| [Electron](docs/integrations/electron.md)                                        | The Vite or esbuild plugin for the main process | Launch the packaged app                |

See [what to deploy](docs/deployment.md) for the files and dependencies
each path needs.

## 📚 Documentation

- [Pass values and handle Go errors](docs/types.md)
- [Pick up Go edits without restarting your server](docs/development.md)
- [Share state across packages or isolate a worker](docs/workers.md)
- [Troubleshoot imports and deployment](docs/troubleshooting.md)
- [Browse all guides](docs/README.md) · [Contribute](CONTRIBUTING.md) · [License](LICENSE)
