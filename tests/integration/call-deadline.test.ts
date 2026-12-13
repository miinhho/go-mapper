import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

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
const window = 16; // GM_MAX_ACTIVE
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
    env: { ...process.env, GO_MAPPER_CALL_TIMEOUT_MS: "1000" },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
