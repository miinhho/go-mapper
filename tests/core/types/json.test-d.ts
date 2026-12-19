import { expectTypeOf, test } from "vitest";
import { JSONValues, type JSONValue } from "./json.go";

test("Go JSON values use bytes for raw documents and strings for numbers and custom JSON", () => {
  type Values = [Uint8Array | null, string, string];
  expectTypeOf(JSONValues).parameters.toEqualTypeOf<[Uint8Array | null, string, JSONValue]>();
  expectTypeOf<JSONValue>().toMatchTypeOf<string>();
  expectTypeOf(JSONValues(null, "1.00", "null")).resolves.toEqualTypeOf<Values>();

  // @ts-expect-error raw JSON uses UTF-8 bytes
  JSONValues("null", "0", "{}");
  // @ts-expect-error numbers retain their exact decimal text
  JSONValues(null, 1, "{}");
  // @ts-expect-error a JSON source string is required
  JSONValues(null, "1", {});
});
