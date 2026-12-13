import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test("worker injects context and preserves tuple ordering, nil values and trailing errors", async () => {
  const { put, tsc, build, dev, run } = await consumer();
  await put(
    "src/results.go",
    `package results

import (
 "context"
 "errors"
)

type Request = context.Context
type Info struct { Count int32 }
func Split(ctx Request, label string, values ...int32) (Info, string, *int32, []int32, error) {
 if ctx.Done() == nil || label == "" {
  return Info{}, "", nil, nil, errors.New("invalid request")
 }
 var first *int32
 if len(values) > 0 { first = &values[0] }
 return Info{int32(len(values))}, label, first, values, ctx.Err()
}
func Empty() (*string, []byte) { return nil, nil }
func Check(ctx context.Context) error { return ctx.Err() }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Split, Empty, Check } from "./results.go";
await Check();
const [info, label, first, values] = await Split("ok", 0, -1);
const failure = await Split("").catch((error: Error) => error.message);
const nil = await Split("nil");
const empty = await Empty();
assert.deepEqual(nil.slice(2), [null, null]);
assert.deepEqual(empty, [null,null]);
console.log(JSON.stringify([info.Count, label, first, values, nil, empty, failure]));
`,
  );
  const expected = [2, "ok", 0, [0, -1], [{ Count: 0 }, "nil", null, null], [null, null], "invalid request"];
  tsc();
  expect(JSON.parse(dev())).toEqual(expected);
  build();
  expect(JSON.parse(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"]))).toEqual(expected);
});
