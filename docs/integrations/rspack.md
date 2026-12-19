# Import Go in a Node.js server with Rspack or Rsbuild

**Available in the next release.**

Use `goModulePlugin()` to import Go functions in a Node.js server built
with Rspack or Rsbuild. If your app also builds a browser bundle, add the
plugin to the server build only. Keep Go imports out of shared modules.

## Add the plugin to your server build

Use `@rspack/core` 2.3.7 or a later 2.x release. If you use Rsbuild,
check the version it uses with `npm ls @rspack/core`.

Install the mapper in your server package. Keep optional dependencies
enabled so npm installs the analyzer and native addon for your platform.

```sh
npm install go-content-mapper
```

Follow the [project setup](../getting-started.md) to check your Go toolchain
and add `contentMappers` to the TypeScript config that covers your server.
Then configure the builder you use.

### Rspack

In `rspack.config.ts`, set the Node target and add `goModulePlugin()` to
your existing plugins. Keep your TypeScript loader and entry settings.

```ts
import { goModulePlugin } from "go-content-mapper/rspack";

export default {
  target: "node",
  plugins: [goModulePlugin()],
};
```

### Rsbuild

In `rsbuild.config.ts`, set the Node target and add the plugin through
`tools.rspack`.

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

## Call Go from server code

Import the function from the file that declares it. For example, if
[`main.go`](../getting-started.md#try-the-greeting-in-a-new-project) is
next to your request handler, you can return its greeting as JSON.

```ts
import { Greet } from "./main.go";

export async function handleGreeting() {
  return Response.json({ message: await Greet() });
}
```

For a complete server with both build configurations, see the
[shipping example](../../examples/rspack/).

## Run the development bundle

Start the watcher for your builder.

| Builder | Command                                        |
| ------- | ---------------------------------------------- |
| Rspack  | `npx rspack --mode development --watch`        |
| Rsbuild | `npx rsbuild build --mode development --watch` |

After the first build, run your emitted server entry with Node in another
terminal. Edit a Go function or its dependencies, wait for the rebuild and
send another request. Restart Node when you change TypeScript, Go
signatures or exported constants used by TypeScript.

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

Copy the entire server output directory and preserve execute permissions
on the workers. Keep `go/` and its manifest, workers and `mapper.node`
outside the public web root.

Install any Node dependencies you excluded from the bundle, then start
your emitted server entry with Node. The prebuilt workers run without
the Go toolchain or Go source files.
