import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("rejects invalid UTF-8 results without losing valid Unicode or restarting the worker", async () => {
  const { directory, put } = await goProject();
  await put(
    "strings.go",
    `package fixture

type Record struct { Text string }
func Invalid() string { return string([]byte{0xff}) }
func InvalidField() Record { return Record{Text: Invalid()} }
func InvalidSlice() []string { return []string{"ok", Invalid()} }
func Unicode() string { return "� 한글 🌐" }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID } from "./api.go";
import { Invalid, InvalidField, InvalidSlice, Unicode } from "./strings.go";

const pid = await PID();
await assert.rejects(Invalid(), /Go result: invalid UTF-8/);
await assert.rejects(InvalidField(), /Go result: field "Text": invalid UTF-8/);
await assert.rejects(InvalidSlice(), /Go result: slice element 1: invalid UTF-8/);
assert.equal(await Unicode(), "� 한글 🌐");
assert.equal(await PID(), pid);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
