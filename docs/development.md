# Pick up edits during development

If your script has already exited, run it again. For a running server,
what you do next depends on whether you changed the code behind a call
or the values your JavaScript module imported.

## Function bodies and local dependencies

With [Node's register hook](node.md) or [Vite SSR](integrations/vite.md),
edit the function and send another request. You can also edit a helper in
another file, change a local Go package it imports or update a file read
by `//go:embed`. Once the mapper detects the edit, the next call to the
affected package builds a new worker. A request just after saving can still
reach the old one.

Calls already running finish on the old worker. The new one starts with
fresh package variables. When the old worker exits, it closes its
[listeners](types.md#listening-after-registration-returns). Create a new
listener, wrap your handler again and register it with the new worker.

If a build fails, fix the file in the diagnostic and call again. If a bad
import prevented Node from starting, rerun the start command. With Vite,
fix the source and refresh the page, even if the error was in a local Go
dependency rather than the file you imported.

## Constants and exports

Changing `const Greeting = "Hi"` won't update a value that JavaScript
already imported. Rebuilding a worker alone can't replace that value.

- **Node:** Restart the process to reload constants and pick up added,
  removed or renamed exports. If you see `Go constants changed`, restart
  even if the call reporting the error didn't use the constant directly.
- **Vite SSR:** Load the server entry with `vite.ssrLoadModule()` on each
  request and refresh. Holding on to an earlier `render` function can keep
  the old value alive.

If you move a function to another file, change the import path too. After
changing a signature, update callers and rerun `npx tsc --noEmit --runExternalCode`.
Reload the module as above if the way you call it changes, for example
from awaiting a result to iterating over a stream.

## Project settings

- After adding, removing or editing `go.mod`, `go.sum`, `go.work` or
  `go.work.sum`, restart Node or the Vite server and any build watchers so
  they use the new dependency graph.
- Set `GOWORK` in the environment that launches your tools. You can set
  `GOFLAGS` there too, or save it with `go env -w`. After changing either,
  restart the server, build and type-check watchers and editor with the
  same environment.
- After editing [worker settings](configuration.md) in `package.json`,
  restart the development server. Rebuild before deploying those settings.

A [production build](deployment.md) doesn't watch your Go sources. Rebuild,
redeploy and restart the app to pick up changes.
