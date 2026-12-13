import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test("a Go panic rejects one call without resetting the worker or replaying the request", async () => {
  const { directory, put } = await goProject();
  await put(
    "panic.go",
    `package fixture

import "sync/atomic"

var attempts atomic.Int32

func Fail() {
  attempts.Add(1)
  panic("fixture panic")
}

func Attempts() int32 { return attempts.Load() }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID } from "./api.go";
import { Attempts, Fail } from "./panic.go";

const pid = await PID();
await assert.rejects(Fail(), { message: "Go function panicked" });
assert.equal(await PID(), pid);
assert.equal(await Attempts(), 1);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
