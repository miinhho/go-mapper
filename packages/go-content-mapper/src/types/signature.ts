import type { NumericKind } from "./index.js";
import type { NumericRule } from "./numbers.js";

export type Leaf = { kind: NumericKind | "bool" | "string" | "bytes" | "text" | "time" | "duration" };
export type ScalarRule = NumericRule | { family: "boolean" | "string" | "bytes" };
export interface RuntimeRules {
  maxDepth: number;
  maxRecursiveRecords: number;
  maxRecursiveSlots: number;
  maxRecursiveBytes: number;
  scalars: Readonly<Partial<Record<Leaf["kind"], ScalarRule>>>;
  nullable: readonly string[];
}
export type ValueType =
  | Leaf
  | { kind: "slice" | "pointer" | "map"; element: ValueType }
  | { kind: "array"; length: number; element: ValueType }
  | { kind: "struct"; ref?: number; fields?: Field[] }
  | { kind: "ref"; ref: number };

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
  params: (ValueType | { kind: "callback"; fields?: { value: ValueType }[] })[];
  variadic?: boolean;
  iterator?: ValueType;
  result: ValueType | { kind: "void" } | { kind: "tuple"; fields: Field[] };
}
