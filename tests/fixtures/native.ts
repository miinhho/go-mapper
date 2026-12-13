import { Add, Divide, EchoInt64, EchoSlice, GoVersion } from "./arithmetic/math.go";
import { Double } from "./arithmetic/helpers.go";
import {
  Clock,
  Empty,
  NativeBounds,
  NativeCount,
  RoundTrip,
  Shape,
  type Item,
  type Result,
} from "./native_result/shape.go";

const timestamp: string = await Clock();
if (!Number.isFinite(Date.parse(timestamp))) {
  throw new Error("Clock returned an invalid timestamp");
}

const bounds = await NativeBounds();
if (!bounds || bounds.length !== 2) {
  throw new Error("NativeBounds must return both integer limits");
}
const [smallest, largest] = bounds;
const items: Item[] = [{ count: (1n << 63n) - 1n, note: "한글" }];
const input: Result = {
  items,
  labels: [],
  counts: [-(1n << 63n)],
  flags: null,
  mask: [],
  ready: false,
  native: largest,
};
const roundTrip = RoundTrip(input);
items[0].note = "changed after the call";

const rejected = Promise.allSettled([
  NativeCount(largest + 1n),
  RoundTrip({ ...input, native: -1n }),
  RoundTrip({ ...input, items: [{ count: 1n << 63n, note: "" }] }),
  RoundTrip({ ...input, items: [{ count: 0n } as Item] }),
]);

const invalid = Promise.allSettled([Add(1.5, 2), Add(2_147_483_648, 0), Divide(20, 0), EchoInt64(1n << 63n)]);
const [
  sum,
  overflow,
  quotient,
  double,
  version,
  rejections,
  min,
  max,
  nil,
  empty,
  populated,
  shapeNil,
  shapeEmpty,
  shapeFull,
  native,
] = await Promise.all([
  Add(10, 20),
  Add(2_147_483_647, 1),
  Divide(20, 4),
  Double(21),
  GoVersion(),
  invalid,
  EchoInt64(-(1n << 63n)),
  EchoInt64((1n << 63n) - 1n),
  EchoSlice(null),
  EchoSlice([]),
  EchoSlice([-4, 0, 2_147_483_647]),
  Shape(null, null, null),
  Shape([], [], []),
  Shape(["", "한글"], [0n, -(1n << 63n)], [false, true]),
  Promise.all([NativeCount(smallest), NativeCount(largest), roundTrip, rejected, Empty({})]),
]);
if (nil !== null) {
  throw new Error("nil slice did not decode to null");
}
console.log(
  JSON.stringify(
    {
      sum,
      overflow,
      quotient,
      double,
      version,
      rejections,
      min,
      max,
      slices: [nil, empty, populated],
      shapes: [shapeNil, shapeEmpty, shapeFull],
      native,
    },
    (_, value: unknown) => {
      if (value instanceof Error) {
        return value.message;
      }
      return typeof value === "bigint" ? { bigint: value.toString() } : value;
    },
  ),
);
