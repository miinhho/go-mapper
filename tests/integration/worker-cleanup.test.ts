import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test.each(["ready", "exit"])("readiness cleanup failure after worker %s", async (mode) => {
  const { directory, put } = await goProject();
  await put(
    "api.go",
    `package fixture

import (
  "fmt"
  "os"
  "path/filepath"
)

func init() {
  log, err := os.OpenFile("starts", os.O_APPEND|os.O_WRONLY, 0600)
  if err != nil { panic(err) }
  dir := filepath.Dir(os.Getenv("GO_MAPPER_READY"))
  fmt.Fprintln(log, os.Getpid())
  log.Close()
  if mode := os.Getenv("TEST_CLEANUP_FAILURE"); mode != "" {
    if err := os.WriteFile("directory", []byte(dir), 0600); err != nil { panic(err) }
    if err := os.WriteFile(filepath.Join(dir, "extra"), nil, 0600); err != nil { panic(err) }
    if mode == "exit" { os.Exit(17) }
  }
}

func PID() int32 { return int32(os.Getpid()) }
`,
  );
  await put("starts", "");
  await put("directory", "");
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { PID } from "./api.go";

const starts = () => readFileSync("starts", "utf8").trim().split(/\\s+/).map(Number);
const mode = process.argv[2];
process.env.TEST_CLEANUP_FAILURE = mode;
try {
  const result = await Promise.allSettled([PID(), PID()]);
  const expected = mode === "exit" ? /Go worker stopped \\(17\\)/ : /ENOTEMPTY|EEXIST/;
  for (const item of result) {
    assert.equal(item.status, "rejected");
    assert.match(String(item.reason), expected);
  }
  assert.throws(() => process.kill(starts().at(-1), 0), { code: "ESRCH" });
} finally {
  const folder = readFileSync("directory", "utf8");
  unlinkSync(join(folder, "extra"));
  rmdirSync(folder);
}
delete process.env.TEST_CLEANUP_FAILURE;
const [first, second] = await Promise.all([PID(), PID()]);
assert.equal(first, second);
assert.equal(starts().length, 2);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts", mode], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
