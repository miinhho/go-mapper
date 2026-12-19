import { expectTypeOf, test } from "vitest";
import type { FromGo, int64 } from "go-content-mapper/types";
import { User as otherUser } from "../../fixtures/other/identity.go";
import {
  LabelFor,
  Product,
  Status,
  Store,
  User,
  type ID,
  type UserID,
  type ProductID,
  type Order,
  type TagID,
  type Visible,
} from "./identity.go";

test("defined Go scalars admit primitives and preserve identity through aliases and nested fields", async () => {
  const user = await User(9007199254740993n);
  const product = await Product(2n);
  expectTypeOf(user).toMatchTypeOf<int64>();
  expectTypeOf(user).toEqualTypeOf<FromGo<ID>>();
  expectTypeOf(user).toEqualTypeOf<FromGo<UserID>>();
  expectTypeOf<keyof Order>().toEqualTypeOf<"User" | "Products">();
  const annotated: UserID = 1n;
  User(annotated);
  expectTypeOf<UserID>().not.toMatchTypeOf<ProductID>();
  expectTypeOf(product).not.toMatchTypeOf<UserID>();
  expectTypeOf(annotated).not.toMatchTypeOf<FromGo<UserID>>();
  User(user);
  const order = await Store({ User: user, Products: [product, 3n] });
  Store(order);
  User(order.User);
  if (order.Products) {
    Product(order.Products[0]);
    // @ts-expect-error IDs in a slice retain their definition
    User(order.Products[0]);
  }

  // @ts-expect-error distinct Go definitions with the same underlying type
  Product(user);
  // @ts-expect-error the package path is part of the definition
  User(await otherUser(1n));
  // @ts-expect-error nested fields keep their identity
  Product(order.User);
  // @ts-expect-error a slice input rejects a different branded type
  Store({ User: 1n, Products: [user] });
  // @ts-expect-error an int64 literal must use bigint
  User(1);
});

test("string and boolean definitions have independent identities", async () => {
  const label = await LabelFor("red");
  const enabled = await Status(true);
  expectTypeOf(label).toMatchTypeOf<string>();
  expectTypeOf(enabled).toMatchTypeOf<boolean>();
  LabelFor(label);
  Status(enabled);
  // @ts-expect-error different defined string types
  LabelFor("red" as FromGo<TagID>);
  // @ts-expect-error different defined boolean types
  Status(false as FromGo<Visible>);
});
