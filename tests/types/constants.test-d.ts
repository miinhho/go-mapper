import { expectTypeOf, test } from "vitest";
import * as status from "./constants.go";

test("Go constants retain their values and defined types without closing the domain", () => {
  expectTypeOf(status.Ready).toEqualTypeOf<true>();
  expectTypeOf(status.Max).toEqualTypeOf<18446744073709551615n>();
  expectTypeOf(status.Pending).toMatchTypeOf<0>();
  expectTypeOf(status.Active).toMatchTypeOf<1>();
  expectTypeOf(status.Premium).toMatchTypeOf<"premium">();
  expectTypeOf(status.Unsupported.unsupportedGoExport).toMatchTypeOf<string>();
  status.SaveState(status.Active);
  status.SaveState(42);
  status.Choose(status.Premium);
  status.Choose("custom");
  // @ts-expect-error Go still distinguishes named string types
  status.Choose(status.Red);
  // @ts-expect-error unexported constants are private
  status.SaveState(status.private);
});
