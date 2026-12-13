import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test("panic and Goexit reject only their own call without replaying or restarting", async () => {
  const { directory, put } = await goProject();
  await put(
    "panic.go",
    `package fixture

import (
  "runtime"
  "sync/atomic"
)

var attempts atomic.Int32

func Fail() {
  attempts.Add(1)
  panic("fixture panic")
}

func Exit() {
  attempts.Add(1)
  runtime.Goexit()
}

func Attempts() int32 { return attempts.Load() }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID } from "./api.go";
import { Attempts, Exit, Fail } from "./panic.go";

const pid = await PID();
await Promise.all([
  assert.rejects(Fail(), { message: "Go function panicked" }),
  assert.rejects(Exit(), { message: "Go function exited" }),
]);
assert.equal(await PID(), pid);
assert.equal(await Attempts(), 2);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("a large byte slice, its response and concurrent small replies have independent lifetimes", async () => {
  const { directory, put } = await goProject();
  await put(
    "bytes.go",
    `package fixture

func RoundTrip(value []byte) []byte { return value }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { RoundTrip } from "./bytes.go";

const bytes = new Uint8Array(2 * 1024 * 1024 + 1).fill(37);
const expected = bytes.slice();
const pending = RoundTrip(bytes);
bytes.fill(0);
const [large, small] = await Promise.all([pending, RoundTrip(Uint8Array.of(1, 2, 3))]);
assert.deepEqual(large, expected);
assert.deepEqual(small, Uint8Array.of(1, 2, 3));
await RoundTrip(bytes);
assert.deepEqual(large, expected);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
