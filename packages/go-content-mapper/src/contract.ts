import type { NumericKind } from "./runtime/numbers.js";
export type ValueType =
  | { kind: NumericKind | "bool" | "string" }
  | { kind: "slice" | "pointer" | "map"; element: ValueType }
  | { kind: "array"; length: number; element: ValueType }
  | { kind: "bytes" }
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

export interface ModuleExports {
  names: string[];
  unsupported?: { name: string; reason: string }[];
}

export interface MappedModule extends ModuleExports {
  text: string;
  mappings: [number, number, number, number, number, number][];
}

export interface WorkerModule {
  schema: string;
  signatures: Signature[];
}

export interface SourceDependencies {
  directories: string[];
  embedDirectories: string[];
  files: string[];
}

export interface RuntimeMetadata extends WorkerModule {
  package: string;
  worker: string;
  workspace: string;
  dependencies: SourceDependencies;
  schemaNs?: number;
  signatures: (Signature & { file: string })[];
}

export interface AnalyzedModule extends ModuleExports, RuntimeMetadata {}
