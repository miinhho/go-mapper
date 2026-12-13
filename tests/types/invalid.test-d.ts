import { test, expectTypeOf } from "vitest";
import { Add, EchoInt64, EchoSlice } from "../fixtures/arithmetic/math.go";
import { FileDigest } from "../fixtures/files/digest.go";
import { Empty, NativeCount, RoundTrip, Shape, type Result } from "../fixtures/native_result/shape.go";
declare const shape: Result;
test("Go inputs and results reject incompatible primitives and shapes", async () => {
  expectTypeOf(Add).parameters.toEqualTypeOf<[number, number]>();
  // @ts-expect-error string is not int32
  await Add("10", 20);
  // @ts-expect-error the second parameter is required
  await Add(10);
  // @ts-expect-error Add returns int32
  const _wrong: string = await Add(10, 20);

  // @ts-expect-error int64 needs bigint
  await EchoInt64(10);
  // @ts-expect-error int32 elements cannot be null
  await EchoSlice([1, null]);
  // @ts-expect-error paths must be strings
  await FileDigest([1]);
  // @ts-expect-error size is int64
  const _wrongSize: number = (await FileDigest("input")).size;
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
