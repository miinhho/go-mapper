import { expectTypeOf, test } from "vitest";
import type { FromGo, int32 } from "go-content-mapper/types";
import { Family, Tree, Hidden, Visit, type Node, type Branch, type Forest } from "./recursive.go";

test("recursive results retain Go field types at each level", async () => {
  const leaf: Node = { Value: 1, Children: null };
  const value = await Tree({ Value: 2, Children: [leaf, null, { Value: 3, Children: [] }] });
  expectTypeOf(value).toEqualTypeOf<FromGo<Node>>();
  expectTypeOf<keyof Node>().toEqualTypeOf<"Value" | "Children">();
  const nodes: Node[] = [value];
  Tree({ Value: 1, Children: nodes });
  // @ts-expect-error direction is not a type parameter on the imported Go declaration
  type _Invalid = Node<"output">;
  expectTypeOf(value.Children?.[0]?.Value).toEqualTypeOf<int32 | undefined>();
  expectTypeOf(value.Children).toEqualTypeOf<Array<FromGo<Node> | null> | null>();

  // @ts-expect-error a descendant still requires a numeric value
  Tree({ Value: 1, Children: [{ Value: "leaf", Children: [] }] });
});

test("mutually recursive records expose nullable links", async () => {
  const leaf: Branch = { Value: 1, Child: null };
  const result = await Family({ Value: 2, Child: { Branch: leaf } });
  Family(result);
  expectTypeOf(result.Child?.Branch?.Value).toEqualTypeOf<int32 | undefined>();
  const forest: FromGo<Forest> = [result];
  expectTypeOf(forest[0].Value).toEqualTypeOf<int32>();
  // @ts-expect-error an input record lacks the scalar brands guaranteed by Go
  forest.push(leaf);
  expectTypeOf(result.Child?.Branch).toEqualTypeOf<FromGo<Branch> | null | undefined>();

  // @ts-expect-error a missing link must be explicit
  Family({ Child: { Branch: {} } });
});

test("private recursive records accept previous Go results", async () => {
  const root = await Hidden({ Value: 1, Children: null });
  await Hidden(root);
  const grove = await Visit({ Root: root });
  await Visit(grove);
  expectTypeOf(grove.Root.Children?.[0]?.Value).toEqualTypeOf<int32 | undefined>();
});
