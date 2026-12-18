# Bundle a Node.js app with esbuild

[Install the mapper](../getting-started.md#add-the-mapper-to-your-project)
and add `goModulePlugin()` to the `plugins` array in your Node ESM build.
The plugin compiles the Go workers and puts them beside the bundle.
Build on the [server's platform](../deployment.md) with esbuild 0.28.2:

```sh
npm install -D esbuild@0.28.2
```

For example, this `build.mjs` bundles `src/main.ts`:

```js
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";

await build({
  entryPoints: ["src/main.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  plugins: [goModulePlugin()],
});
```

Keep Go imports in source files on disk. The plugin follows esbuild's
resolvers for aliases and external modules, but can't discover imports
that another plugin creates only in a virtual module or custom loader.

Check types with TypeScript, then run the build. There's no separate
`go-mapper build` step.

```sh
npx tsc --noEmit --runExternalCode
node build.mjs
```

If you see `Native asset already exists with different contents` after
an upgrade, set `outdir` to a new directory and rebuild. The plugin won't
overwrite a different `mapper.node`. Deploy from the new directory instead.

Copy the entire `dist/` directory to the server. Keep `mapper.node` beside
each worker executable and preserve execute permissions. The example needs
neither `node_modules` nor a Go installation on the server. If you mark
packages as external, install those dependencies alongside the bundle.

```sh
node dist/main.mjs
```

If the bundle runs locally but not on the server,
[check the native files](../troubleshooting.md#missing-native-files).
