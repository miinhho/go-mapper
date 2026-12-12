import { Add, Double, EchoInt64, EchoSlice } from "./arithmetic/math.go";
import { FileDigest } from "./files/digest.go";
import { Empty, NativeCount, RoundTrip, Shape, type Result } from "./native_result/shape.go";

await Add("10", 20);
await Add(10);
const wrong: string = await Add(10, 20);
await Double(10);
await EchoInt64(10);
await EchoSlice([1, null]);
await FileDigest([1]);
const wrongSize: number = (await FileDigest("input")).size;
const count: number | undefined = (await Shape([], [], [])).items?.[0]?.count;

declare const shape: Result;
await NativeCount(1);
await RoundTrip({ ...shape, native: 1 });
await RoundTrip({ ...shape, items: [{ count: 0n }] });
await Empty(1);
