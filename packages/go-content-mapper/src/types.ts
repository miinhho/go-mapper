import { checkedNumber, type Numeric, type NumericKind, type Primitive } from "./runtime/numbers.js";
export type { Branded, Numeric } from "./runtime/numbers.js";
function numeric<K extends NumericKind>(kind: K): (value: Primitive<K>) => Numeric<K, "output"> {
  return (value: Primitive<K>): Numeric<K, "output"> => checkedNumber(kind, value, "value");
}

export type int8 = Numeric<"int8", "output">;
export const int8 = numeric("int8");
export type int16 = Numeric<"int16", "output">;
export const int16 = numeric("int16");
export type int32 = Numeric<"int32", "output">;
export const int32 = numeric("int32");
export type int64 = Numeric<"int64", "output">;
export const int64 = numeric("int64");
export type int = Numeric<"int", "output">;
export const int = numeric("int");
export type uint8 = Numeric<"uint8", "output">;
export const uint8 = numeric("uint8");
export type uint16 = Numeric<"uint16", "output">;
export const uint16 = numeric("uint16");
export type uint32 = Numeric<"uint32", "output">;
export const uint32 = numeric("uint32");
export type uint64 = Numeric<"uint64", "output">;
export const uint64 = numeric("uint64");
export type uint = Numeric<"uint", "output">;
export const uint = numeric("uint");
export type float32 = Numeric<"float32", "output">;
export const float32 = numeric("float32");
export type float64 = Numeric<"float64", "output">;
export const float64 = numeric("float64");
export { uint8 as byte, int32 as rune };
