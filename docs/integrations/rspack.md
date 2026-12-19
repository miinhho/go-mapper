# Import Go in Node.js with Rspack or Rsbuild

Use `goModulePlugin()` in the Node build that serves your requests. Keep
Go imports out of browser entries and shared modules. The
[shipping example](../../examples/rspack/) builds the same TypeScript
server with Rspack 2.3.7 or Rsbuild 2.3.10.

## Install the plugin

For a new project, start with the [development toolchain](../getting-started.md)
and a Go module. When using an existing TypeScript project, add
[`contentMappers`](../getting-started.md#add-the-mapper-to-your-project)
to the TypeScript config that includes your server.

The published 0.2.0 package doesn't include `go-content-mapper/rspack`.
Use a checkout with the plugin. Build the archives on the same OS and
CPU architecture as the machine running Rspack or Rsbuild. Follow the
[Linux setup](../../CONTRIBUTING.md#build-from-a-linux-checkout) for
Bazelisk and Go 1.27, or see the [Windows toolchain](../../.github/actions/windows-toolchain/action.yml).
From the checkout root, run:

```sh
export GOROOT="$(go env GOROOT)"
bazel build -c opt //:packages
```

In PowerShell, use `$env:GOROOT = go env GOROOT` instead of `export`.
From your Node project, install both archives from the same build.
Replace `/path/to/go-mapper` with the checkout path.

```sh
npm install -D /path/to/go-mapper/bazel-bin/tools/release/mapper.tgz /path/to/go-mapper/bazel-bin/tools/release/platform.tgz
```

If you copied the example, [run its scripts](../../examples/rspack/README.md#run-the-server).
Otherwise, choose the configuration for your builder.

## Rspack

In [rspack.config.ts](../../examples/rspack/rspack.config.ts), set
`target: "node"` and add the plugin alongside your TypeScript loader.

```ts
import { goModulePlugin } from "go-content-mapper/rspack";

export default {
  target: "node",
  plugins: [goModulePlugin()],
  // Keep your entry, output and loader rules.
};
```

Run `npx rspack --mode development --watch` during development.
Build for deployment with `npx rspack --mode production`.

## Rsbuild

Set the Node target and add the same plugin through `tools.rspack` in
[rsbuild.config.ts](../../examples/rspack/rsbuild.config.ts).

```ts
import { defineConfig } from "@rsbuild/core";
import { goModulePlugin } from "go-content-mapper/rspack";

export default defineConfig({
  output: { target: "node" },
  tools: {
    rspack(config) {
      config.plugins.push(goModulePlugin());
    },
  },
});
```

Run `npx rsbuild build --mode development --watch` while editing.
Build for deployment with `npx rsbuild build --mode production` so the plugin
packages the workers even if `NODE_ENV` is set to `development`.

## Run the development bundle

Start Node in another terminal after the first build. In the example,
run `node dist/server.cjs`. Edit a Go function or its dependencies,
wait for the rebuild and send another request. Restart Node after changing
TypeScript, Go signatures or exported constants used by TypeScript.

On shutdown, stop accepting requests and let Node exit naturally. The
[example](../../examples/rspack/src/server.ts) closes its HTTP server on
SIGINT and SIGTERM. Calling `process.exit()` skips cleanup of temporary
worker executables.

## Deploy the Node server

Stop the watcher and build in production mode on the
[target platform](../deployment.md). Start with an empty output directory
so you don't ship workers from earlier builds. The example clears
`dist/` before writing each build.

Copy the entire output directory, keeping the executable permissions
and the `go/` directory with its manifest, workers and `mapper.node`.
Keep these files private. Start the example with `node dist/server.cjs`.
It runs without Go, the project sources or an installed mapper package.
If your build leaves other Node dependencies external, install them on
the server too.
