import { describe, expectTypeOf, test } from "vitest";
import type { FromGo, int32, int64, uint8 } from "go-content-mapper/types";
import { Flags, Label, Lookup, Read, Save, type Count, type Reading } from "./records.go";

test("concrete Go generic instances and aliases preserve their own field types", () => {
  const input: Reading = { value: 1 };
  expectTypeOf(Read(input)).resolves.toEqualTypeOf<FromGo<Reading>>();
  expectTypeOf(Read(input)).resolves.toEqualTypeOf<{ value: FromGo<Count> }>();
  expectTypeOf<FromGo<Count>>().toMatchTypeOf<int32>();
  expectTypeOf(Label).toEqualTypeOf<(box: { value: string }) => Promise<{ value: string }>>();

  // @ts-expect-error the alias is bound to Count, not string
  Read({ value: "1" });
  // @ts-expect-error the other instantiation requires a string
  Label(input);
});

describe("map key types", () => {
  test("named string keys and an external generic struct compose", () => {
    type Input = Record<string, { V: number; Valid: boolean }> | null;
    type Output = Record<string, { V: int32; Valid: boolean }> | null;
    expectTypeOf(Lookup).toEqualTypeOf<(values: Input) => Promise<Output>>();

    // @ts-expect-error sql.Null still requires its Valid flag
    Lookup({ row: { V: 1 } });
  });

  test("integer and boolean keys retain their scalar types", () => {
    type Input = Map<bigint, Map<boolean, number> | null> | null;
    type Output = Map<int64, Map<boolean, uint8> | null> | null;
    expectTypeOf(Flags).toEqualTypeOf<(values: Input) => Promise<Output>>();

    // @ts-expect-error integer keys cannot be object property names
    Flags({ "0": null });
    // @ts-expect-error boolean keys cannot be strings
    Flags(new Map([[1n, new Map([["false", 1]])]]));
  });
});

test("promotion respects tags and nullable embedded pointers", () => {
  const input = { id: 2n, value: 1, header: { Name: "row" }, Parent: null, Total: null };
  expectTypeOf(Save(input)).resolves.toEqualTypeOf<{
    id: int64;
    value: FromGo<Count>;
    header: { Name: string };
    Parent: { Address: string } | null;
    Total: string | null;
  }>();
  Save({ ...input, Parent: { Address: "127.0.0.1" }, Total: "12345678901234567890" });

  // @ts-expect-error embedded private structs still promote exported fields
  Save({ value: 1, header: input.header, Parent: null, Total: null });
  // @ts-expect-error big.Int uses its text representation
  Save({ ...input, Total: 3n });
});
