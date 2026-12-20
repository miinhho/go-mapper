import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

describe("Go context cancellation", () => {
  test("a deadline cancels the Go context while uncancellable calls can still commit once", async () => {
    const { directory, put } = await goProject();
    await put(
      "deadline.go",
      `package fixture

import (
  "context"
  "sync/atomic"
)

var attempts atomic.Int32
var commits atomic.Int32
var release = make(chan struct{})
var done = make(chan struct{})
var canceled = make(chan struct{})

func Block(ctx context.Context) {
  <-ctx.Done()
  close(canceled)
}

func ObserveCancellation() { <-canceled }

func Commit() int32 {
  attempts.Add(1)
  <-release
  result := commits.Add(1)
  close(done)
  return result
}

func Attempts() int32 { return attempts.Load() }
func Commits() int32 { return commits.Load() }
func Release() bool { close(release); return true }
func Observe() int32 { <-done; return commits.Load() }
`,
    );
    await put(
      "entry.ts",
      `import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { PID } from "./api.go";
import { Attempts, Block, Commit, Commits, Observe, ObserveCancellation, Release } from "./deadline.go";

const pid = await PID();
const pending = Promise.all([
  assert.rejects(Commit(), { name: "TimeoutError" }),
  assert.rejects(Block(), { name: "TimeoutError" }),
]);
// Start the observer later so its deadline extends beyond the blocked call's.
await delay(3000);
assert.equal(await Attempts(), 1);
assert.equal(await PID(), pid);
const observer = Observe();
await pending;
await ObserveCancellation();
assert.equal(await Commits(), 0);
await Release();
assert.equal(await observer, 1);
assert.equal(await Attempts(), 1);
assert.equal(await PID(), pid);
`,
    );
    const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")], {
      env: { ...process.env, GO_MAPPER_CALL_TIMEOUT_MS: "10000" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  test("aborting a running call cancels its Go context and leaves the worker usable", async () => {
    const { directory, put } = await goProject();
    await put(
      "abort.go",
      `package fixture

import "context"

var started = make(chan struct{})
var canceled = make(chan struct{})

func Block(ctx context.Context) {
  close(started)
  <-ctx.Done()
  close(canceled)
}

func WaitForStart() { <-started }
func WaitForCancellation() { <-canceled }
`,
    );
    await put(
      "entry.ts",
      `import assert from "node:assert/strict";
import { withOptions } from "go-content-mapper";
import { PID } from "./api.go";
import { Block, WaitForCancellation, WaitForStart } from "./abort.go";

const pid = await PID();
const controller = new AbortController();
const reason = new Error("running call canceled");
const running = withOptions(Block, { signal: controller.signal })();

await WaitForStart();
controller.abort(reason);
await assert.rejects(running, (error) => error === reason);

await WaitForCancellation();
assert.equal(await PID(), pid);
`,
    );

    const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], {
      cwd: directory,
      env: { ...process.env, GO_MAPPER_CONCURRENCY: "2" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });
});

describe("cancellation at capacity", () => {
  test("abandoned Go calls release a full request window before returning", async () => {
    const { directory, put } = await goProject();
    await put(
      "hold.go",
      `package fixture

import "sync/atomic"

var release = make(chan struct{})
var started atomic.Int32

func Hold() {
  started.Add(1)
  <-release
}

func Stall() { select {} }

func Release() int32 {
  close(release)
  return started.Load()
}
`,
    );
    await put(
      "entry.ts",
      `import assert from "node:assert/strict";
import { PID } from "./api.go";
import { Hold, Release, Stall } from "./hold.go";

const pid = await PID();
const window = 3;
await Promise.all(Array.from({ length: window }, () => assert.rejects(Hold(), { name: "TimeoutError" })));
assert.equal(await Release(), window);
assert.equal(await PID(), pid);

// Two full windows of user functions remain live after cancellation.
for (let batch = 0; batch < 2; batch++) {
  await Promise.all(Array.from({ length: window }, () => assert.rejects(Stall(), { name: "TimeoutError" })));
}
await assert.rejects(PID(), /Go worker busy/);
`,
    );
    const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")], {
      env: { ...process.env, GO_MAPPER_CALL_TIMEOUT_MS: "1000", GO_MAPPER_CONCURRENCY: "3" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  test("a full worker rejects reentry, cancels queued requests and releases stalled streams", async () => {
    const { directory, put } = await goProject();
    await put(
      "package.json",
      JSON.stringify({ type: "module", "go-content-mapper": { concurrency: 1, timeout: { stream: 100 } } }),
    );
    await put(
      "queue.go",
      `package fixture

import (
  "context"
  "iter"
  "sync"
  "sync/atomic"
)

var count atomic.Int32

func FanOut(report func()) {
  var wg sync.WaitGroup
  for range 5 {
    wg.Go(report)
  }
  wg.Wait()
}

func Progress(report func()) { report() }
func Increment()             { count.Add(1) }
func Count() int32           { return count.Load() }
func Idle(ctx context.Context) iter.Seq[int32] {
  return func(yield func(int32) bool) { <-ctx.Done() }
}
`,
    );
    await put(
      "entry.ts",
      `import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { withOptions } from "go-content-mapper";
import { PID } from "./api.go";
import { Count, FanOut, Idle, Increment, Progress } from "./queue.go";

const pid = await PID();
const ready = Promise.withResolvers();
const release = Promise.withResolvers();
const running = withOptions(Progress, { timeout: { stream: false } })(async () => {
  await assert.rejects(Count(), { code: "GM_BUSY" });
  ready.resolve();
  await release.promise;
});
await Promise.race([ready.promise, running]);
const controller = new AbortController();
const reason = new Error("queued call canceled");
const queued = withOptions(Increment, { signal: controller.signal })();
await setImmediate();
controller.abort(reason);
await assert.rejects(queued, (error) => error === reason);
release.resolve();
await running;
await assert.rejects(withOptions(Increment, { signal: AbortSignal.abort() })(), { name: "AbortError" });
assert.equal(await Count(), 0);
// A single call can issue four concurrent callbacks at this capacity.
await assert.rejects(
  withOptions(FanOut, { timeout: { stream: false } })(() => new Promise(() => {})),
  /callback limit reached/,
);
await Progress(() => {});
await assert.rejects(Idle().next(), { name: "TimeoutError" });
assert.equal(await PID(), pid);
`,
    );
    const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });
});
