import assert from "node:assert/strict";
import { NativeBounds, RoundTrip, type Result } from "./shape.go";

const bounds = await NativeBounds();
assert.ok(bounds && bounds.length === 2);
const [, maximum] = bounds;
const input: Result = {
  items: [{ count: (1n << 63n) - 1n, note: "한글" }],
  labels: [],
  counts: null,
  flags: null,
  mask: [],
  ready: false,
  native: maximum,
};

const result = await RoundTrip(input);
assert.equal(result.ready, true);
assert.equal(result.native, maximum);
assert.deepEqual(result.items, input.items);
await assert.rejects(RoundTrip({ ...input, native: -1n }), { message: "native must be nonnegative" });
console.log("verified");
