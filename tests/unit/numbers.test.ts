import { expect, expectTypeOf, test } from "vitest";
import * as go from "../../packages/go-content-mapper/dist/types/index.js";

test("mixed integer inputs preserve both primitives", () => {
  expectTypeOf<go.Numeric<"int8" | "int64", "input">>().toEqualTypeOf<number | bigint>();
});

test.each([
  [go.int8, -128, 127],
  [go.int16, -32768, 32767],
  [go.int32, -2147483648, 2147483647],
  [go.uint8, 0, 255],
  [go.uint16, 0, 65535],
  [go.uint32, 0, 4294967295],
] as const)("validates narrow integers %#", (check, min, max) => {
  expect(check(min)).toBe(min);
  expect(check(max)).toBe(max);
  for (const value of [min - 1, max + 1, 0.5, NaN, Infinity]) {
    expect(() => check(value)).toThrow(TypeError);
  }
});
test.each([go.int64, go.int])("signed bigint bounds %#", (check) => {
  expect(check(-(1n << 63n))).toBe(-(1n << 63n));
  expect(() => check(1n << 63n)).toThrow(TypeError);
});
test.each([go.uint64, go.uint])("unsigned bigint bounds %#", (check) => {
  expect(check((1n << 64n) - 1n)).toBe((1n << 64n) - 1n);
  expect(() => check(-1n)).toThrow(TypeError);
  expect(() => check(1n << 64n)).toThrow(TypeError);
});
test("float32 rounds to single precision without silent overflow or collapse to zero", () => {
  expect(go.float32(0.1)).toBe(Math.fround(0.1));
  expect(go.float64(0.1)).toBe(0.1);
  expect(go.float32(-0)).toBe(-0);
  expect(go.float32(Infinity)).toBe(Infinity);
  expect(go.float64(NaN)).toBeNaN();
  expect(() => go.float32(1e100)).toThrow(TypeError);
  expect(() => go.float32(1e-100)).toThrow(TypeError);
});
