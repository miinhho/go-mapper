import assert from "node:assert/strict";
import { sampling } from "../../support/property.ts";
import fc from "fast-check";
import { Inspect, Represent, Restore } from "./values.go";

const row = fc.option(fc.array(fc.option(fc.integer()), { maxLength: 8 }));
const records = fc.record({
  Count: fc.bigInt({ min: -(1n << 63n), max: (1n << 63n) - 1n }),
  Data: fc.option(fc.uint8Array({ maxLength: 256 })),
  Rows: fc.option(fc.dictionary(fc.string({ unit: "binary" }), row, { maxKeys: 8, noNullPrototype: true })),
});

await fc.assert(
  fc.asyncProperty(records, async (input) => {
    const rows = Object.values(input.Rows ?? {});
    let expected = 0n;
    for (const values of rows) {
      for (const n of values ?? []) {
        expected += BigInt(n ?? 0);
      }
    }
    const [output, nil, count, sum] = await Inspect(input);
    assert.equal(nil, input.Data === null);
    assert.equal(count, rows.length);
    assert.equal(sum, expected);
    assert.equal(output.Count, input.Count);
    assert.deepEqual(output.Data && [...output.Data], input.Data && [...input.Data]);
    assert.deepEqual(output.Rows === null ? null : { ...output.Rows }, input.Rows);
  }),
  sampling,
);

const encoder = new TextEncoder();
await fc.assert(
  fc.asyncProperty(
    fc.string({ unit: "binary" }),
    fc.float({ noNaN: true }),
    fc.double({ noNaN: true }),
    async (text, single, wide) => {
      const bytes = encoder.encode(text);
      const view = new DataView(new ArrayBuffer(12));
      view.setFloat32(0, single);
      view.setFloat64(4, wide);
      const bits32 = view.getUint32(0);
      const bits64 = view.getBigUint64(4);
      const [actual, b32, b64] = await Represent(text, single, wide);
      assert.deepEqual(actual && [...actual], [...bytes]);
      assert.equal(b32, bits32);
      assert.equal(b64, bits64);
      assert.deepEqual(await Restore(bytes, bits32, bits64), [text, single, wide]);
    },
  ),
  {
    ...sampling,
    examples: [
      ["", -0, 0],
      ["\uFEFF한글\0", Infinity, -Infinity],
      ["🙂", 2 ** -149, Number.MIN_VALUE],
    ],
  },
);
