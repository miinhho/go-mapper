import fc from "fast-check";
import { expect, test } from "vitest";
import { compileSignature } from "../../../packages/go-content-mapper/src/types/compile.js";
import { sampling } from "../../support/property.ts";

const table = { kind: "map", key: { kind: "string" }, element: { kind: "int32" } } as const;
const codec = compileSignature(
  { name: "Table", params: [table], result: table },
  {
    scalars: { int32: { family: "integer", bits: 32 } },
    maxDepth: 128,
    maxRecursiveRecords: 65536,
    maxRecursiveSlots: 262144,
    maxRecursiveBytes: 67108864,
    nullable: ["map"],
  },
);

const key = fc.oneof(
  fc.constantFrom("", "__proto__", "constructor", "toString", "한글"),
  fc.string({ unit: "binary" }),
);

test("map input and output agree with independently constructed entries", () => {
  fc.assert(
    fc.property(fc.uniqueArray(key, { maxLength: 16 }), (keys) => {
      const entries = keys.map((name, index) => ({ field0: index, field1: name }));
      const expected = Object.fromEntries(keys.map((name, index) => [name, index]));
      const encoded = codec.encode([expected]);
      expect(encoded).toEqual({ arg0: { values: expect.arrayContaining(entries) } });
      expect(encoded.arg0).toHaveProperty("values.length", entries.length);
      expect(codec.decode({ values: entries.reverse() })).toStrictEqual(expected);
    }),
    sampling,
  );
});

test("duplicate Go map keys cannot silently overwrite a previous result", () => {
  fc.assert(
    fc.property(key, fc.integer(), (field1, field0) => {
      const values = [
        { field0, field1 },
        { field0: ~field0, field1 },
      ];
      expect(() => codec.decode({ values })).toThrow("duplicate map key");
    }),
    { ...sampling, examples: [["__proto__", 1]] },
  );
});
