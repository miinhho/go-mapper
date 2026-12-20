import { fromBinary, fromJson, isMessage, toBinary } from "@bufbuild/protobuf";
import { ValueSchema } from "@bufbuild/protobuf/wkt";
import { describe, expect, test } from "vitest";
import { compileSignature } from "../../../packages/go-content-mapper/src/types/compile.js";

const echo = compileSignature(
  { name: "Echo", params: [{ kind: "dynamic" }], result: { kind: "dynamic" } },
  {
    maxDepth: 128,
    maxRecursiveSlots: 262144,
    maxRecursiveBytes: 67108864,
    maxRecursiveRecords: 65536,
    scalars: {},
    nullable: ["dynamic"],
  },
);

describe("dynamic value conversion", () => {
  test("dynamic data preserves prototype keys, fractions, signed zero and shared subtrees", () => {
    const child = { ["__proto__"]: [null, [], {}, false, -0, 0.25, "한글", Number.MAX_SAFE_INTEGER] };
    const input = { a: child, b: child };
    const value = echo.encode([input]).arg0;
    if (!isMessage(value, ValueSchema)) {
      throw new Error("missing protobuf Value");
    }
    const wire = toBinary(ValueSchema, value);
    expect(echo.decode(fromBinary(ValueSchema, wire))).toStrictEqual(input);
    expect(echo.decode(echo.encode([null]).arg0)).toBeNull();
  });

  test("dynamic results reject plain objects in place of a protobuf Value", () => {
    expect(() => echo.decode({})).toThrow("Go worker result must be a protobuf Value");
  });

  test("dynamic input rejects lossy or ambiguous data before invoking Go", () => {
    for (const value of [
      undefined,
      1n,
      Infinity,
      NaN,
      2 ** 53,
      -(2 ** 53),
      new Date(),
      new Map(),
      new Uint8Array(),
      "\ud800",
    ]) {
      expect(() => echo.encode([{ nested: [value] }])).toThrow('argument 1["nested"][0]');
    }
    expect(() => echo.encode([Object.assign([1], { extra: 2n })])).toThrow("non-index property");
    const sparse: number[] = [];
    sparse[1] = 1;
    expect(() => echo.encode([sparse])).toThrow("argument 1[0]");
    expect(() => echo.encode([{ "\ud800": true }])).toThrow("invalid string key");
    expect(() => echo.encode([{ [Symbol()]: 1 }])).toThrow("symbol key");
    expect(() => echo.decode(fromJson(ValueSchema, 2 ** 53))).toThrow("safe integer");
  });
});

describe("recursion and size limits", () => {
  test("dynamic conversion detects cycles, limits depth, and reads getters once", () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    expect(() => echo.encode([cyclic])).toThrow("cyclic");
    let deep: unknown = 0;
    for (let i = 0; i < 128; i++) {
      deep = { child: deep };
    }
    expect(echo.decode(echo.encode([deep]).arg0)).toStrictEqual(deep);
    expect(() => echo.encode([{ deep }])).toThrow("exceeds");
    let reads = 0;
    const { arg0 } = echo.encode([
      {
        get key() {
          return ++reads;
        },
      },
    ]);
    expect(echo.decode(arg0)).toEqual({ key: 1 });
    expect(reads).toBe(1);
  });

  test("shared arrays and objects consume the same budget across arguments", () => {
    const value = { kind: "dynamic" } as const;
    const codec = compileSignature(
      { name: "Pair", params: [value, value], result: value },
      {
        maxDepth: 128,
        maxRecursiveSlots: 262144,
        maxRecursiveBytes: 67108864,
        maxRecursiveRecords: 3,
        scalars: {},
        nullable: ["dynamic"],
      },
    );
    const leaf = {};
    const pair = [leaf, leaf];
    expect(() => codec.encode([pair, leaf])).toThrow("argument 2 exceeds 3 recursive records");
    expect(codec.decode(codec.encode([pair, null]).arg0)).toStrictEqual(pair);
  });

  test("dynamic records charge shared array slots and text including map keys", () => {
    const value = { kind: "dynamic" } as const;
    const codec = compileSignature(
      { name: "Echo", params: [value], result: value },
      {
        maxDepth: 128,
        maxRecursiveRecords: 10,
        maxRecursiveSlots: 5,
        maxRecursiveBytes: 3,
        scalars: {},
        nullable: ["dynamic"],
      },
    );
    const wide = [null, null];
    expect(() => codec.encode([[wide, wide]])).toThrow("fields and collection entries");
    expect(() => codec.encode([{ a: "abc" }])).toThrow("bytes of text");
    expect(() => codec.encode([{ a: "ab" }])).not.toThrow();
  });
});
