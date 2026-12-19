import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";

test("concurrent Go projects can edit their module independently", async () => {
  const [first, second] = await Promise.all([goProject(), goProject()]);
  expect(first.workspace).not.toBe(second.workspace);
  const original = await readFile(join(second.workspace, "go.mod"), "utf8");
  await writeFile(join(first.workspace, "go.mod"), "module example.org/changed\n");
  expect(await readFile(join(second.workspace, "go.mod"), "utf8")).toBe(original);
});
