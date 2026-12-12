import { expect, test } from "vitest";
import type { Signature } from "../../packages/go-content-mapper/dist/types/signature.js";
import { decodeResult, prepareArguments } from "../../packages/go-content-mapper/dist/runtime/protobuf.js";

const signature: Signature = {
  name: "Update",
  params: [{ kind: "struct", fields: [{ name: "count", value: { kind: "int" } }] }],
  result: { kind: "slice", element: { kind: "int64" } },
};

test("validated arguments are independent from the objects passed by the caller", () => {
  const input = { count: 2n };
  const args = prepareArguments(signature, [input]);
  input.count = 3n;
  expect(args).toEqual({ arg0: { field0: 2n } });
  expect(() => prepareArguments(signature, [{}])).toThrow("argument 1.count is required");
  expect(() => prepareArguments(signature, [{ count: 1 }])).toThrow("argument 1.count must be int");
});

test("result decoding preserves nil, empty slices and full-width integers", () => {
  expect(decodeResult(signature.result, undefined)).toBeNull();
  expect(decodeResult(signature.result, { values: [] })).toEqual([]);
  expect(decodeResult(signature.result, { values: [(1n << 63n) - 1n] })).toEqual([(1n << 63n) - 1n]);
});

test("input initialization inspects nested fields once and snapshots buffers", () => {
  let reads = 0;
  const data = new Uint8Array([1, 255]);
  const send: Signature = {
    name: "Upload",
    params: [
      { kind: "slice", element: { kind: "struct", fields: [{ name: "body", value: { kind: "bytes" } }] } },
    ],
    result: { kind: "void" },
  };
  const input = prepareArguments(send, [
    [
      {
        get body() {
          reads++;
          return data;
        },
      },
    ],
  ]);
  data[0] = 0;
  expect(reads).toBe(1);
  expect(input).toEqual({ arg0: { values: [{ field0: new Uint8Array([1, 255]) }] } });
  expect(() => prepareArguments(send, [[{ body: [] }]])).toThrow("argument 1[0].body");
});

test("rejects ambiguous JS values before protobuf normalization", () => {
  const call: Signature = {
    name: "Send",
    params: [{ kind: "pointer", element: { kind: "int32" } }, { kind: "int64" }, { kind: "float32" }],
    result: { kind: "void" },
  };
  expect(prepareArguments(call, [null, 1n, 0])).toEqual({ arg0: undefined, arg1: 1n, arg2: 0 });
  expect(() => prepareArguments(call, [undefined, 1n, 0])).toThrow("argument 1");
  expect(() => prepareArguments(call, ["42", 1n, 0])).toThrow("argument 1");
  expect(() => prepareArguments(call, [0, 42, 0])).toThrow("argument 2");
  expect(() => prepareArguments(call, [0, 42n, 1e-100])).toThrow("argument 3");
});
