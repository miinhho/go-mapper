import { numericCheck } from "./numbers.js";

declare const fromGo: unique symbol;

// Only one member carries the result marker, keeping the symbol out of keyof.
export type GoType<T, Result> = T | (T & { readonly [fromGo]: Result });

/** The value returned by Go for an imported Go type, including scalar brands. */
export type FromGo<T> = T extends { readonly [fromGo]: infer Result } ? Result : never;

declare const goType: unique symbol;
export interface Brand<K extends NumericKind | "time" | "duration"> {
  readonly [goType]: K;
}

// Concrete intersections keep the Go name visible to the language service.
export type int8 = number & Brand<"int8">;
export const int8 = numeric("int8");

export type int16 = number & Brand<"int16">;
export const int16 = numeric("int16");

export type int32 = number & Brand<"int32">;
export const int32 = numeric("int32");

export type int64 = bigint & Brand<"int64">;
export const int64 = numeric("int64");

export type int = bigint & Brand<"int">;
export const int = numeric("int");

export type uint8 = number & Brand<"uint8">;
export const uint8 = numeric("uint8");

export type uint16 = number & Brand<"uint16">;
export const uint16 = numeric("uint16");

export type uint32 = number & Brand<"uint32">;
export const uint32 = numeric("uint32");

export type uint64 = bigint & Brand<"uint64">;
export const uint64 = numeric("uint64");

export type uint = bigint & Brand<"uint">;
export const uint = numeric("uint");

export type float32 = number & Brand<"float32">;
export const float32 = numeric("float32");

export type float64 = number & Brand<"float64">;
export const float64 = numeric("float64");

export { uint8 as byte, int32 as rune };

export type Time = string & Brand<"time">;
export type Duration = bigint & Brand<"duration">;

/** Data accepted by Go any and empty interfaces. Numbers decode as Go float64. */
export type DynamicValue =
  | null
  | boolean
  | string
  | number
  | DynamicValue[]
  | { [key: string]: DynamicValue };

interface TemporalResults {
  time: Time;
  duration: Duration;
}

interface NumericResults {
  int8: int8;
  int16: int16;
  int32: int32;
  int64: int64;
  int: int;
  uint8: uint8;
  uint16: uint16;
  uint32: uint32;
  uint64: uint64;
  uint: uint;
  float32: float32;
  float64: float64;
}

type Widen<T> = T extends bigint ? bigint : T extends string ? string : T extends boolean ? boolean : number;

declare const definedType: unique symbol;

export interface Definition<ID extends string> {
  readonly [definedType]: ID;
}

// An optional identity admits plain literals but excludes values branded by another Go definition.
export type Defined<Base, ID extends string, Mode extends "input" | "output"> = Mode extends "input"
  ? Widen<Base> & Partial<Definition<ID>>
  : Base & Definition<ID>;

export type Temporal<K extends keyof TemporalResults, Mode extends "input" | "output"> = Mode extends "input"
  ? Widen<TemporalResults[K]>
  : TemporalResults[K];

export type NumericKind = keyof NumericResults;
type Primitive<K extends NumericKind> = Widen<NumericResults[K]>;
export type Branded<K extends NumericKind> = NumericResults[K];
export type Numeric<K extends NumericKind, Mode extends "input" | "output"> = Mode extends "input"
  ? Primitive<K>
  : Branded<K>;

function numeric<K extends NumericKind>(kind: K) {
  // Standalone constructors have no analyzer. Use the width encoded in the
  // Go name and the 64-bit input envelope for native int and uint.
  const bits = Number(kind.match(/\d+$/)?.[0] ?? 64);
  const check = numericCheck(
    kind,
    kind.startsWith("float")
      ? { family: "float", bits }
      : { family: "integer", bits, unsigned: kind.startsWith("u") },
  );

  return (value: Primitive<K>): Branded<K> => check(value, "value") as Branded<K>;
}
