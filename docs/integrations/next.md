# Import Go in the Next.js App Router

Use Next.js 16.5.3 with Turbopack and the Node.js runtime. Start in the
app directory with the [development toolchain](../getting-started.md)
and a Go module. For a working app, see the [catalog example](../../examples/nextjs/).

## Configure an existing app

Build the mapper with `bazel build //:pkg` from this checkout and
install [the local package](../../CONTRIBUTING.md#build-from-a-linux-checkout)
in your app. Keep the mapper in `dependencies` and install the supported
TypeScript version with `npm install -D typescript@7.1.1-rc`.

Add this top-level entry to the TypeScript config used by Next.js, alongside
`compilerOptions`. Keep your Next.js compiler settings and route includes.

```json
{
  "contentMappers": [{ "package": "go-content-mapper", "extensions": [".go"] }]
}
```

Wrap your existing export in `next.config.mjs`. If you use a plugin such
as MDX, wrap its result with `withGoMapper(withMDX(nextConfig))`.
The mapper adds the Turbopack rule for `*.go`. Remove any existing rule
for that pattern.

```js
import { withGoMapper } from "go-content-mapper/next";

export default withGoMapper({});
```

Change the build script in `package.json`. Run these scripts from the app root.

```json
{
  "scripts": {
    "dev": "next dev",
    "build": "go-mapper next build",
    "start": "next start"
  }
}
```

## Call Go on the server

With the [example catalog](../../examples/nextjs/catalog/products.go) in
`catalog/products.go`, render its products in `app/page.tsx`:

```tsx
import { GetProducts } from "../catalog/products.go";

export default async function Page() {
  const products = (await GetProducts()) ?? [];
  return (
    <ul>
      {products.map((p) => (
        <li key={p.id}>{p.name}</li>
      ))}
    </ul>
  );
}
```

Next.js can run this component while prerendering. For a search submitted
in the browser, call Go inside a [Server Action](../../examples/nextjs/app/actions.ts)
or a [Route Handler](../../examples/nextjs/app/api/products/route.ts).
Client Components can use `import type { Product } from "../catalog/products.go"`.
Keep runtime imports in Node.js server code. Browser and Edge runtimes
cannot run Go workers.

Run `npm run dev` and refresh after editing a Go function. To check types
separately, run `npx next typegen` followed by
`npx tsc --noEmit --runExternalCode`. If you set `typescript.tsconfigPath`,
pass that same path to `tsc -p`.

## Build and deploy

Run `npm run build` on the [target platform](../deployment.md). The CLI
generates route types, runs TypeScript with the Go mapper enabled and
then runs the Next.js build. It skips Next.js's duplicate type check
only after the selected project passes. Go workers are ready for
prerendering and [share state by default](../workers.md).

- **Standard server.** Deploy `.next/`, your Next.js config, `package.json`
  and installed production dependencies. Include `public/` and
  `.go-mapper/turbopack/` if present. Apps that import only Go constants
  need no workers. Run `npm start` from that directory.
- **Standalone server.** Set `output: "standalone"` in your wrapped
  config before building. Deploy the contents of `.next/standalone/`,
  including hidden directories. The CLI includes the Go workers, static
  assets and `public/`. Run `node server.js` from the deployment directory.

In a monorepo, set `outputFileTracingRoot` explicitly. Use the app
directory if all runtime files live there, as in the
[example config](../../examples/nextjs/next.config.mjs). If the app uses
shared workspace packages, set it to the workspace root. Deploy the
entire standalone directory and start the server from the nested app
directory, for example `apps/web` for a project at `apps/web`.

Preserve worker execute permissions. Serve public files through Next.js
and keep `.go-mapper/` private. Deploy to a fresh directory before
switching traffic so running processes can finish using their own workers.

If the build reports unmanaged Go assets, inspect the directory named
in the error. The mapper refuses to overwrite files that have changed
or disappeared since the previous build. Move that directory aside
before rebuilding and keep any files you added outside it.
