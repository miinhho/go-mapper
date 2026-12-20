import { describe, expectTypeOf, test } from "vitest";
import { createListener } from "go-content-mapper";
import type { FromGo, int32, int64 } from "go-content-mapper/types";
import type { Order, UserID } from "./identity.go";
import { Changes, Events, Orders, Register, Report, RequiresReply, Scan, Transform } from "./streams.go";

describe("stream output types", () => {
  test("iterators expose only the yielded values", () => {
    expectTypeOf(Changes()).toEqualTypeOf<AsyncIterable<int64 | null>>();
    expectTypeOf(Events()).toEqualTypeOf<AsyncIterable<int32>>();
  });

  test("callbacks and iteration infer every argument from the Go declaration", () => {
    const items = Scan(
      () => {},
      "path",
      (done, total, file) => {
        expectTypeOf(done).toEqualTypeOf<int32>();
        expectTypeOf(total).toEqualTypeOf<int32>();
        expectTypeOf(file).toEqualTypeOf<string | null>();
      },
    );
    expectTypeOf(items).toEqualTypeOf<AsyncIterable<int64>>();
    Scan(
      () => {},
      "path",
      // @ts-expect-error The final callback argument can be null.
      (_done, _total, _file: string) => {},
    );
  });

  test("callbacks and iterators preserve imported Go identities", () => {
    const order: Order = { User: 1n, Products: [2n] };
    const items = Orders(order, (id, saved) => {
      expectTypeOf(id).toEqualTypeOf<FromGo<UserID>>();
      expectTypeOf(saved).toEqualTypeOf<FromGo<Order>>();
      expectTypeOf(saved).toMatchTypeOf<Order>();
    });
    expectTypeOf(items).toEqualTypeOf<AsyncIterable<FromGo<Order>>>();
  });

  test("progress items and final results have independent output types", () => {
    expectTypeOf(Report).toEqualTypeOf<
      (label: string, progress: (item: int32) => void, ...rest: string[]) => Promise<int64>
    >();
    // @ts-expect-error the progress callback receives an int32
    Report("label", (_value: string) => {});
    RequiresReply(async (n) => n > 0);
    // @ts-expect-error callbacks must return a boolean
    RequiresReply((n) => n);
  });
});

test("listener.wrap infers callback arguments from Register", () => {
  const listener = createListener();
  Register(
    listener.wrap(async (event) => {
      expectTypeOf(event).toEqualTypeOf<FromGo<Order>>();
      // @ts-expect-error the Go event has no such field
      void event.Missing;
    }),
  );
});

test("iterator input and tuple replies accept Go inputs and preserve output identities", () => {
  const order: Order = { User: 1n, Products: [2n] };
  async function* rows() {
    yield order;
  }
  const result = Transform(rows(), (user) => {
    expectTypeOf(user).toEqualTypeOf<FromGo<UserID>>();
    return [order, "ok"];
  });
  expectTypeOf(result).toEqualTypeOf<AsyncIterable<FromGo<Order>>>();
  Transform(result, async () => [null, "missing"]);
  // @ts-expect-error synchronous arrays are not AsyncIterable
  Transform([order], () => [order, "ok"]);
  // @ts-expect-error a trailing Go error is not part of the tuple
  Transform(rows(), () => [order, "ok", null]);
});
