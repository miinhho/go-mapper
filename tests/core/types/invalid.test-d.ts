import { test, expectTypeOf } from "vitest";
import type { int64 } from "go-content-mapper/types";
import { Add, EchoSlice } from "../../fixtures/arithmetic/math.go";
import { FileDigest } from "../../fixtures/files/digest.go";
import { Empty, NativeCount, RoundTrip, Shape, type Result } from "../../fixtures/native_result/shape.go";
declare const shape: Result;
test("Go inputs and results reject incompatible primitives and shapes", async () => {
  // @ts-expect-error string is not int32
  await Add("10", 20);
  // @ts-expect-error the second parameter is required
  await Add(10);
  // @ts-expect-error Add returns int32
  const _wrong: string = await Add(10, 20);

  // @ts-expect-error int32 elements cannot be null
  await EchoSlice([1, null]);
  expectTypeOf(FileDigest).returns.resolves.toEqualTypeOf<{ size: int64; sha256: string }>();
  // @ts-expect-error paths must be strings
  await FileDigest([1]);
  // @ts-expect-error nested count is int64
  const _count: number | undefined = (await Shape([], [], [])).items?.[0]?.count;

  // @ts-expect-error native int requires bigint
  await NativeCount(1);
  // @ts-expect-error native field requires bigint
  await RoundTrip({ ...shape, native: 1 });
  // @ts-expect-error note is required
  await RoundTrip({ ...shape, items: [{ count: 0n }] });
  // @ts-expect-error empty struct still requires an object
  await Empty(1);
});

test("mixed integer inputs preserve both primitives", () => {
  expectTypeOf<import("go-content-mapper/types").Numeric<"int8" | "int64", "input">>().toEqualTypeOf<
    number | bigint
  >();
});
