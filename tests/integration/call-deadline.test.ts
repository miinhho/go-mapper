import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test("a timed-out Go call can still commit once while its worker serves other calls", async () => {
  const { directory, put } = await goProject();
  await put(
    "deadline.go",
    `package fixture

import "sync/atomic"

var attempts atomic.Int32
var commits atomic.Int32
var release = make(chan struct{})
var done = make(chan struct{})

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
import { Attempts, Commit, Commits, Observe, Release } from "./deadline.go";

const pid = await PID();
const pending = assert.rejects(Commit(), { name: "TimeoutError" });
// Start the observer later so its deadline extends beyond the blocked call's.
await delay(3000);
assert.equal(await Attempts(), 1);
assert.equal(await PID(), pid);
const observer = Observe();
await pending;
assert.equal(await Commits(), 0);
await Release();
assert.equal(await observer, 1);
assert.equal(await Attempts(), 1);
assert.equal(await PID(), pid);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
