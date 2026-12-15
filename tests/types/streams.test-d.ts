import { expectTypeOf, test } from "vitest";
import type { int32, int64 } from "go-content-mapper/types";
import { Changes, Events, Report, RequiresReply, Scan } from "./streams.go";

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

test("progress items and final results have independent output types", () => {
  expectTypeOf(Report).toEqualTypeOf<
    (label: string, progress: (item: int32) => void, ...rest: string[]) => Promise<int64>
  >();
  // @ts-expect-error the progress callback receives an int32
  Report("label", (_value: string) => {});
  expectTypeOf(RequiresReply.unsupportedGoExport).toMatchTypeOf<string>();
});
