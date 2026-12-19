# Go Content Mapper guides

[Call your first Go function](getting-started.md) in a new or existing TypeScript project.

## Work on your app

- [Run TypeScript and Go directly in Node.js](node.md)
- [Bundle a Node server with Rspack or Rsbuild](integrations/rspack.md)
- [Use Go in a Vite SSR app without importing it in the browser](integrations/vite.md)
- [Call Go from Next.js Server Components, Server Actions and Route Handlers](integrations/next.md)
- [Call Go from Electron with electron-vite, Vite or esbuild](integrations/electron.md)
- [Know when to reload a module or restart your server](development.md)
- [Pass values, handle errors and stream results](types.md)

## Ship to production

[Compare deployment options](deployment.md) or go straight to your build tool:
[TypeScript](integrations/typescript.md), [SWC](integrations/swc.md),
[esbuild](integrations/esbuild.md), [Vite SSR](integrations/vite.md#build-and-deploy-both-entries)
or [Next.js](integrations/next.md#build-and-deploy).

## Run a service

- [Choose which packages share state and cancel slow calls](workers.md)
- [Look up worker settings and environment variables](configuration.md)
- [Diagnose stale imports, build errors and missing files](troubleshooting.md)
- [Measure startup and call latency](benchmarks.md)
