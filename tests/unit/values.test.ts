import { expect, test } from "vitest";
import type { Signature } from "../../packages/go-content-mapper/dist/contract.js";
import { decodeResult } from "../../packages/go-content-mapper/dist/runtime/connect-client.js";
import { prepareArguments } from "../../packages/go-content-mapper/dist/runtime/values.js";

const signature: Signature = {
  name: "Update",
  params: [{ kind: "struct", fields: [{ name: "count", value: { kind: "int" } }] }],
  result: { kind: "slice", element: { kind: "int64" } },
};

test("validated arguments are independent from the objects passed by the caller", () => {
  const input = { count: 2n };
  const args = prepareArguments(signature, [input]);
  input.count = 3n;
  expect(args).toEqual([{ count: 2n }]);
  expect(() => prepareArguments(signature, [{}])).toThrow("argument 1.count is required");
  expect(() => prepareArguments(signature, [{ count: 1 }])).toThrow("argument 1.count must be int");
});

test("result decoding preserves nil, empty slices and full-width integers", () => {
  expect(decodeResult(signature.result, undefined)).toBeNull();
  expect(decodeResult(signature.result, { values: [] })).toEqual([]);
  expect(decodeResult(signature.result, { values: [(1n << 63n) - 1n] })).toEqual([(1n << 63n) - 1n]);
});
