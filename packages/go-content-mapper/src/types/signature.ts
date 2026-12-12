import type { NumericKind } from "./numbers.js";
export type Leaf = { kind: NumericKind | "bool" | "string" | "bytes" | "time" | "duration" };
export type ValueType =
  | Leaf
  | { kind: "slice" | "pointer" | "map"; element: ValueType }
  | { kind: "array"; length: number; element: ValueType }
  | { kind: "struct"; fields?: Field[] };

export interface Field {
  name: string;
  value: ValueType;
}

export type Value =
  | null
  | number
  | bigint
  | Uint8Array
  | boolean
  | string
  | Value[]
  | { [key: string]: Value };

export interface Signature {
  name: string;
  params: ValueType[];
  variadic?: boolean;
  result: ValueType | { kind: "void" };
}
