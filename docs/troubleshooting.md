# Troubleshoot Go imports

## My server still returns the old value

If you changed a function body, send another request after the mapper has
detected the edit. If you changed an imported constant or moved an export,
[reload the module](development.md#constants-and-exports): restart Node or
load the Vite SSR entry again on the next request. Changing a Go dependency
in `go.mod` needs a [server restart](development.md#project-settings).

Check the start command too. `go-content-mapper/prebuilt` loads the last
build, not your source files. Use `go-content-mapper/register` for local
Node development or rebuild before running the production entry again.

## TypeScript can't find a Go export

Check that you imported from the file declaring the function, not just
another file in its package. Run `npx tsc --noEmit --runExternalCode` from
the project root. If the command passes but your editor still reports an
error, select the workspace TypeScript version and restart its language
server. In VS Code, install the TypeScript Native Preview extension and
use the [template's workspace settings](../template/basic/.vscode/settings.json)
to enable the native service and content mappers for trusted projects.
If both checks fail, compare the top-level `contentMappers` entry with
[the starter config](getting-started.md).

If the export has an `unsupportedGoExport` property, inspect its value in
the editor. It identifies the part of the signature that can't be mapped.
Expose a Go wrapper using [supported types](types.md) and import that instead.

## Missing native files

For `Missing Go analyzer`, `Missing native files` or a native package
version mismatch, check the platform that runs Node:

```sh
node -p "process.platform + '-' + process.arch"
```

For example, on `linux-x64`, run `npm ls go-content-mapper @go-content-mapper/linux-x64`.
The two versions must match. Reinstall on the target platform rather than
copying `node_modules` from another OS. Run `npm ci --include=optional` in
development or `npm ci --omit=dev --include=optional` on the server.

If the lockfile lacks the target package,
update it in a clean checkout with `npm install --include=optional` on the
target platform and redeploy it before running `npm ci`. Restart your tools
and retry. On Linux, use a glibc image rather than Alpine with musl.

If a **bundle** can't load `mapper.node`, installing packages won't replace
a missing build asset. Look next to the worker executable: in the examples
that's `dist/` for esbuild or `dist/server/go/` for Vite. Copy the entire
build again, preserving execute permissions on the workers. If the files
are present but the loader rejects the binary, [check the build platform](deployment.md).

## No prebuilt Go binding

For TypeScript or SWC, check that `dist/.go/manifest.json` and
`dist/.go/register.mjs` reached the server. A shell glob like `dist/*`
can skip `.go/`. Copy `dist/` itself and retry the start command.

If both files are there, keep the importing JavaScript in its original
location relative to `.go/`. A nested `package.json` between the importer
and the output root stops the search. Use literal relative Go imports,
then emit JavaScript and run `npx go-mapper build` again. For
`Invalid Go registration`, rebuild with the mapper version installed on
the server and redeploy the entire output together.

## Node can't find a package after deployment

Read the package name in `ERR_MODULE_NOT_FOUND`. For TypeScript and SWC,
`go-content-mapper` must be in `dependencies`, not just `devDependencies`.
For Vite SSR, keep `go-content-mapper` and the packages your server imports
at runtime in `dependencies`. If esbuild should have bundled the missing
package, remove it from `external`, rebuild and [redeploy `dist/`](integrations/esbuild.md).

For a package you need at runtime, install it as a production dependency
in the source project. Ship the updated `package.json` and `package-lock.json`,
run `npm ci --omit=dev` in the deployment directory and retry the start
command for [TypeScript](integrations/typescript.md#run-the-emitted-javascript),
[SWC](integrations/swc.md#run-without-swc-or-go), [esbuild](integrations/esbuild.md)
or [Vite SSR](integrations/vite.md#build-and-deploy-both-entries).

## The worker won't start

Calls waiting for startup fail together. Fix the cause before making another
call, which starts a new worker.

- `Go worker startup timed out`: check for an `init()` waiting on a file or
  network service. If initialization legitimately takes longer, increase
  [`timeout.startup`](configuration.md), not the call timeout.
- `Incompatible Go worker protocol` or `GM_BINDINGS`: rebuild with the version
  of `go-content-mapper` installed for the app. Deploy the new worker and
  JavaScript bindings together, then restart Node.
- `GM_IPC_OPEN`: read the worker's stderr in the Node logs and check that the
  service account can access shared memory.
- `GM_SHM_FULL` during startup: [check available shared memory](workers.md#linux-shared-memory).
  Your function hasn't run, but at stage `ipc.open` Go has already run the
  package initializers. A new worker will run them again.

If startup succeeds but a call rejects with `TimeoutError`, check
[queueing and call deadlines](workers.md#call-deadlines) instead.
