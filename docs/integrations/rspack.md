# Import Go in a Node.js server with Rspack or Rsbuild

**Available in the next release.**

Use the same Rspack plugin with either builder. Import Go from server
code and keep it out of modules shared with the browser. To try both
builders on the same app, run the [shipping example](../../examples/rspack/).

## Add the plugin to your server build

In a Node project with a [Go module and development toolchain](../getting-started.md),
install the mapper with optional dependencies enabled.

```sh
npm install -D go-content-mapper
```

Add [`contentMappers`](../getting-started.md#add-the-mapper-to-your-project)
to the TypeScript config that includes your server. Then choose your builder.

### Rspack

In [rspack.config.ts](../../examples/rspack/rspack.config.ts), set the
Node target and add `goModulePlugin()` to your existing plugins. Keep
your TypeScript loader and entry settings.

```ts
import { goModulePlugin } from "go-content-mapper/rspack";

export default {
  target: "node",
  plugins: [goModulePlugin()],
};
```

### Rsbuild

In [rsbuild.config.ts](../../examples/rspack/rsbuild.config.ts), set the
Node target and add the plugin through `tools.rspack`.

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

## Run the development bundle

Start the watcher for your builder.

| Builder | Command                                        |
| ------- | ---------------------------------------------- |
| Rspack  | `npx rspack --mode development --watch`        |
| Rsbuild | `npx rsbuild build --mode development --watch` |

After the first build, run the server bundle in another terminal. The
example uses `node dist/server.cjs`. Edit a Go function or its dependencies,
wait for the rebuild and send another request. Restart Node when you
change TypeScript, Go signatures or exported constants used by TypeScript.

To let the mapper clean up temporary workers, [close the HTTP server](../../examples/rspack/src/server.ts)
on SIGINT and SIGTERM and let Node exit naturally.

## Deploy the Node server

Stop the watcher. Build on the [target platform](../deployment.md) with
a clean output directory. Select production mode explicitly so the build
includes Go workers even when `NODE_ENV` is set to `development`.

| Builder | Command                               |
| ------- | ------------------------------------- |
| Rspack  | `npx rspack --mode production`        |
| Rsbuild | `npx rsbuild build --mode production` |

Copy the entire output directory, preserving execute permissions on the
workers. Keep `go/` and its manifest, workers and `mapper.node` private.
Install any Node dependencies you excluded from the bundle.

Start the server with Node. The example runs with `node dist/server.cjs`
without Go, the original sources or an installed mapper package.
