import { expectTypeOf, test } from "vitest";
import type { DynamicValue } from "go-content-mapper/types";
import { EchoDynamic, ParseDynamic } from "./dynamic.go";

test("any and interface{} expose the same recursive data union", () => {
  expectTypeOf(EchoDynamic).toEqualTypeOf<(value: DynamicValue) => Promise<DynamicValue>>();
  expectTypeOf(ParseDynamic).toEqualTypeOf<
    (values: Record<string, DynamicValue> | null) => Promise<DynamicValue>
  >();
  ParseDynamic({ data: [null, { active: true, count: 1.5, name: "row" }] });
  // @ts-expect-error Go any cannot carry arbitrary JavaScript values
  EchoDynamic({ items: [undefined] });
  // @ts-expect-error bigint requires a typed numeric parameter
  ParseDynamic({ id: 1n });
});
