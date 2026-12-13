import { expectTypeOf, test } from "vitest";
import type { int32, int64 } from "go-content-mapper/types";
import { Check, Gather, Misplaced, Split } from "./results.go";

test("a leading Go context is supplied by the worker", () => {
  expectTypeOf(Check).toEqualTypeOf<() => Promise<void>>();
  expectTypeOf(Gather).parameters.toEqualTypeOf<[string, ...number[]]>();

  // @ts-expect-error the request context is not a user argument
  Check(null);
  // @ts-expect-error the variadic tail still requires int32 inputs
  Gather("name", 1n);
  expectTypeOf(Misplaced.unsupportedGoExport).toMatchTypeOf<string>();
  // @ts-expect-error a non-leading context is unsupported
  Misplaced("name");
});

test("Go result tuples retain slot order, nullability and branded fields", () => {
  expectTypeOf(Split).toEqualTypeOf<(value: number) => Promise<[int32, boolean]>>();
  expectTypeOf(Gather("name", 1, 2)).resolves.toEqualTypeOf<
    [{ value: int32 }, int64 | null, Uint8Array | null]
  >();
});
