import { expectTypeOf, test } from "vitest";
import type { int32 } from "go-content-mapper/types";
import { Family, Tree, type Node, type Branch } from "./recursive.go";

test("recursive results retain Go field types at each level", async () => {
  const leaf: Node = { Value: 1, Children: null };
  const value = await Tree({ Value: 2, Children: [leaf, null, { Value: 3, Children: [] }] });
  expectTypeOf(value.Children?.[0]?.Value).toEqualTypeOf<int32 | undefined>();
  expectTypeOf(value.Children).toEqualTypeOf<Array<Node<"output"> | null> | null>();

  // @ts-expect-error a descendant still requires a numeric value
  Tree({ Value: 1, Children: [{ Value: "leaf", Children: [] }] });
});

test("mutually recursive records expose nullable links", async () => {
  const result = await Family({ Child: { Branch: { Child: null } } });
  expectTypeOf(result.Child?.Branch).toEqualTypeOf<Branch<"output"> | null | undefined>();

  // @ts-expect-error a missing link must be explicit
  Family({ Child: { Branch: {} } });
});
