import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";

test("promoted recursive fields refer to complete records", async () => {
  const { put, tsc, dev } = await consumer();
  await put(
    "src/records.go",
    `package records

type A struct { Next *A; Link *B }
type B struct { A; Label string }
type C struct { A; Count int32 }
func Echo(x C) C { return x }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import type { FromGo } from "go-content-mapper/types";
import { Echo, type C } from "./records.go";

const leaf = { Next: null, Link: null };
const branch = { Next: leaf, Link: null, Label: "child" };
const root = { Next: { Next: null, Link: branch }, Link: branch, Count: 3 };
const result: FromGo<C> = await Echo(root);
assert.deepEqual(result, root);
assert.equal(result.Next?.Link?.Label, "child");
if (false) {
  // @ts-expect-error B requires Label in addition to the promoted fields
  await Echo({ ...root, Link: leaf });
}
console.log("ok");
`,
  );
  tsc();
  expect(dev()).toBe("ok");
});
