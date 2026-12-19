# Deploy a Node.js app without Go

Build on the same OS and CPU architecture as your server. The worker is a
native executable, so copying a Windows build into a Linux container won't
work. Use Linux x64 with glibc 2.28 or later, macOS arm64 or Windows x64. On Linux,
build on the oldest distribution you support to avoid requiring a newer
glibc than the server has.

The build machine needs the [development toolchain](getting-started.md).
The server needs Node.js 24.13.1 or later, but not the Go sources, Go
compiler or TypeScript. Keep worker executables and their execute permissions
when you copy the build.

## What goes on the server?

Choose the tool that builds your JavaScript. The paths below assume you
write the output to `dist/`.

- [TypeScript](integrations/typescript.md) or [SWC](integrations/swc.md):
  send the entire `dist/` directory, including hidden `dist/.go/`, plus
  `package.json` and `package-lock.json`. Install production dependencies
  including `go-content-mapper` and its native package. Start Node with
  `--import go-content-mapper/prebuilt`.
- [esbuild](integrations/esbuild.md): send `dist/` and run `node dist/main.mjs`.
  The example bundles the JavaScript dependencies. If you exclude any from
  your bundle, install those packages on the server too.
- [Rspack or Rsbuild](integrations/rspack.md#deploy-the-node-server): copy
  the complete production output including `go/`. Install any dependencies
  excluded from the bundle and run the server entry with Node.
- [Vite SSR](integrations/vite.md#build-and-deploy-both-entries): serve
  `dist/client/` as static assets. Deploy all of `dist/server/` with your
  Node server and its production dependencies, including `go-content-mapper`.
  Start your server as usual, without a mapper preload.
- [Next.js](integrations/next.md#build-and-deploy): build with `go-mapper next build`.
  For `next start`, ship `.next/` and include `.go-mapper/turbopack/` if generated.
  For standalone output, deploy the contents of `.next/standalone/`
  and run `node server.js` from the deployed app directory.
- [Nuxt](integrations/nuxt.md#deploy-on-nodejs) with Nitro's Node server preset
  needs the entire `.output/` directory. Run `node .output/server/index.mjs`
  and serve only `.output/public/` as static files.

Before deploying, check whether your Go packages rely on separate copies of
shared state. The development server runs one worker per Go package, but a
production build shares one by default. [Isolate packages](workers.md#worker-configuration)
that need independent state, then rebuild.

## Build in Docker

For a runnable example, use the [basic template](../template/basic/) with
its [Dockerfile](../template/basic/Dockerfile). Run these commands from the
template directory, not the `src/` project used in the other guides:

```sh
docker build --platform linux/amd64 -t hello-go .
docker run --rm --platform linux/amd64 hello-go
```

The container prints `Hello Go (feat: TypeScript)` and exits. The build
stage compiles TypeScript and Go, then removes development dependencies.
The runtime stage copies `package.json`, `node_modules` and `dist/` into a
Node image. For a service with many concurrent calls, check the container's
[shared memory limit](workers.md#linux-shared-memory).
