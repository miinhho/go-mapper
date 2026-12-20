import { sampling } from "../../support/property.ts";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { int32, int64, uint64, float32 } from "../../../packages/go-content-mapper/src/types/index.js";

describe("integer ranges", () => {
  test.each([
    ["int64", int64, -(2n ** 63n), 2n ** 63n - 1n],
    ["uint64", uint64, 0n, 2n ** 64n - 1n],
  ] as const)("%s accepts exactly its mathematical interval", (_name, check, min, max) => {
    fc.assert(
      fc.property(fc.bigInt({ min, max }), (value) => {
        expect(check(value)).toBe(value);
      }),
      sampling,
    );
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 2n ** 64n }), (delta) => {
        expect(() => check(min - delta)).toThrow(TypeError);
        expect(() => check(max + delta)).toThrow(TypeError);
      }),
      sampling,
    );
  });

  test("signed 32-bit values keep their sign and width", () => {
    fc.assert(
      fc.property(fc.integer(), (value) => {
        expect(int32(value)).toBe(value);
      }),
      sampling,
    );
  });
});

test("every representable float32 survives including signed zero and NaN", () => {
  fc.assert(
    fc.property(fc.float(), (value) => {
      expect(float32(value)).toBe(value);
    }),
    { ...sampling, examples: [[NaN], [-0]] },
  );
});
