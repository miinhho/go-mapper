# Worker configuration

Set project defaults under `go-content-mapper` in your application's
`package.json`. For example, to allow 16 in-flight requests per worker,
wait up to 30 seconds for an ordinary call and allow five seconds between
stream events, add:

```json
{
  "go-content-mapper": {
    "concurrency": 16,
    "timeout": { "call": 30000, "stream": 5000 }
  }
}
```

## Which package.json applies?

The mapper searches upward from the directory below and uses the **first**
`package.json` it finds. It doesn't merge settings from parent packages or
search past `node_modules`. In a monorepo, a nested `package.json` without
mapper settings can therefore leave you with the built-in defaults.

| How you run or build                   | Search starts in                                                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Node with `go-content-mapper/register` | Directory of the Node entry file, or the working directory if there's no entry file                                                    |
| Vite SSR, development or build         | Vite project root                                                                                                                      |
| Next.js, development or build          | Next.js app directory                                                                                                                  |
| `go-mapper build`                      | Directory containing the selected tsconfig                                                                                             |
| esbuild plugin                         | Directory containing the explicit `tsconfig`, otherwise esbuild's working directory (`absWorkingDir` or the process working directory) |
| Rspack and Rsbuild                     | Rspack compiler context                                                                                                                |

After changing `package.json`, restart the [development process](development.md).
Production builds include the settings in the output. [Rebuild and redeploy](deployment.md)
to change them. Editing `package.json` beside the deployed JavaScript won't
change the worker settings.

## Settings and environment overrides

Set environment variables before starting Node to override individual
settings without rebuilding. For example, `GO_MAPPER_CALL_TIMEOUT_MS=60000`
changes the ordinary call timeout to one minute. With the example above,
the stream timeout stays at five seconds.

| `go-content-mapper` field | Default                 | Environment variable            |
| ------------------------- | ----------------------- | ------------------------------- |
| `isolate`                 | `[]`                    | None                            |
| `concurrency`             | `32`                    | `GO_MAPPER_CONCURRENCY`         |
| `timeout.startup`         | `10000`                 | `GO_MAPPER_STARTUP_TIMEOUT_MS`  |
| `timeout.call`            | `10000`                 | `GO_MAPPER_CALL_TIMEOUT_MS`     |
| `timeout.stream`          | Inherits `timeout.call` | `GO_MAPPER_STREAM_TIMEOUT_MS`   |
| `timeout.shutdown`        | `4000`                  | `GO_MAPPER_SHUTDOWN_TIMEOUT_MS` |

`isolate` lists Go package directories relative to `package.json`. Each
listed package gets its own [production worker](workers.md#worker-configuration).
Use exact directories, not file names or globs. Listing `./src/jobs` doesn't
isolate `./src/jobs/archive`. The directories must exist even in development,
where packages already run separately.

`concurrency` accepts integers from 1 to 128 **per worker**. Account for
[open streams](workers.md#leave-room-for-short-calls) and
[shared memory](workers.md#linux-shared-memory) before increasing it.
A canceled request can release its slot while Go is still working. Have
your Go functions [honor cancellation](workers.md#call-deadlines) to stop
that work.

Timeouts are integers from 1 to 2147483647 milliseconds. Use numbers in
JSON and decimal digits only in environment variables. Only `timeout.stream`
also accepts `false`, and only in `package.json` or `withOptions`.

- `startup` covers waiting for a worker to become ready, including Go
  package initialization. It doesn't limit compilation time.
- `call` limits an ordinary call, including time in the queue.
- `stream` limits waits for progress on calls with callbacks or iterators.
  `false` disables those deadlines.
- `shutdown` gives a worker time to exit. If it's still running, Node sends
  `SIGTERM` halfway through this period and `SIGKILL` at the end.

## Override one call

Use [`withOptions`](workers.md#call-deadlines) for a request-specific
`signal`, `timeout.call` or `timeout.stream`. Each explicit timeout takes
precedence over the corresponding environment variable and project setting.
If no layer sets `stream`, it inherits the effective `call` value, including
a per-call override. If any layer sets `stream`, changing `call` alone won't
change the stream timeout.
