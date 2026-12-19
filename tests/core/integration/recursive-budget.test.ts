import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("shared trees fail within the expansion limit and leave the worker usable", async () => {
  const { directory, put } = await goProject();
  await put(
    "tree/tree.go",
    `package tree

type Node struct { Left, Right *Node }
var calls int32

func Echo(root Node) Node { calls++; return root }
func Count() int32 { return calls }

func Shared() *Node {
  n := &Node{}
  for range 16 { n = &Node{n, n} }
  return n
}
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { Echo, Count, Shared } from "./tree/tree.go";
const leaf = { Left: null, Right: null };
const pair = { Left: leaf, Right: leaf };
assert.deepEqual(await Echo(pair), pair);
let root = leaf;
for (let i = 0; i < 16; i++) {
  root = { Left: root, Right: root };
}
await assert.rejects(async () => Echo(root), /recursive records/);
await assert.rejects(async () => Shared(), /recursive records/);
assert.equal(await Count(), 1);
assert.deepEqual(await Echo(leaf), leaf);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
