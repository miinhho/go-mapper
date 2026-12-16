import type { NumericKind } from "./index.js";
import type { NumericRule } from "./numbers.js";

type MapKey = {
  scalarID?: string;
  kind: Exclude<NumericKind, "float32" | "float64"> | "bool" | "string" | "jsonNumber" | "duration";
};
export type Leaf = {
  scalarID?: string;
  kind:
    | NumericKind
    | "bool"
    | "string"
    | "bytes"
    | "text"
    | "time"
    | "duration"
    | "rawJSON"
    | "jsonNumber"
    | "json";
};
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
  | { kind: "slice" | "pointer"; element: ValueType }
  | { kind: "map"; key: MapKey; element: ValueType }
  | { kind: "dynamic" }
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
  | Map<number | bigint | boolean, Value>
  | Value[]
  | { [key: string]: Value };

export type Result = ValueType | { kind: "tuple"; fields: Field[] };

export interface Signature {
  name: string;
  params: (
    | ValueType
    | { kind: "callback"; fields?: { value: ValueType }[]; element?: Result }
    | { kind: "iterator"; element: ValueType }
  )[];
  variadic?: boolean;
  iterator?: ValueType;
  result: Result | { kind: "void" };
}
