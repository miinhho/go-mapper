import { describe, expectTypeOf, test } from "vitest";
import type { FromGo, Duration, Time, int32, int64 } from "go-content-mapper/types";
import { Add, EchoInt64, EchoSlice } from "../../fixtures/arithmetic/math.go";
import { RoundTrip, Clock, type Count } from "../../fixtures/native_result/shape.go";
import { EchoDelay, RecordBatch } from "./batch.go";

describe("branded Go values", () => {
  test("plain inputs and precise branded results", () => {
    expectTypeOf(Add).toEqualTypeOf<(a: number, b: number) => Promise<int32>>();
    expectTypeOf(EchoInt64).toEqualTypeOf<(value: bigint) => Promise<int64>>();
    expectTypeOf(EchoSlice).toEqualTypeOf<(values: number[] | null) => Promise<int32[] | null>>();
    // @ts-expect-error wide integers require bigint
    EchoInt64(1);
  });

  test("nested output fields retain the declared Go width", () => {
    type Output = Awaited<ReturnType<typeof RoundTrip>>;
    expectTypeOf<NonNullable<Output["items"]>[number]["count"]>().toEqualTypeOf<FromGo<Count>>();
    expectTypeOf<FromGo<Count>>().toMatchTypeOf<int64>();
    expectTypeOf<Output["mask"]>().toEqualTypeOf<int32[] | null>();
  });
});

test("time, pointers and variadic procedures", () => {
  expectTypeOf(Clock).returns.resolves.toEqualTypeOf<Time>();
  expectTypeOf(RecordBatch).toEqualTypeOf<(delay: bigint | null, ...items: number[]) => Promise<void>>();
  expectTypeOf(EchoDelay).toEqualTypeOf<(delay: bigint) => Promise<Duration>>();
  // @ts-expect-error optional pointers require explicit null
  RecordBatch(undefined);
});
