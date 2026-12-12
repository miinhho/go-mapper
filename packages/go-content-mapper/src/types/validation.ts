import { checkedNumber } from "./numbers.js";
import type { Leaf, Signature, ValueType } from "./signature.js";

export function nullable(type: ValueType) {
  return type.kind === "map" || type.kind === "pointer" || type.kind === "slice" || type.kind === "bytes";
}

export function normalizeArguments(signature: Signature, args: readonly unknown[]) {
  if (signature.variadic) {
    const fixed = signature.params.length - 1;
    if (args.length < fixed) throw new TypeError(`${signature.name} needs at least ${fixed} arguments`);
    return [...args.slice(0, fixed), args.length === fixed ? null : args.slice(fixed)];
  }
  if (args.length !== signature.params.length)
    throw new TypeError(`${signature.name} needs ${signature.params.length} arguments`);
  return args;
}

export function checkedLeaf(type: Leaf, value: unknown, path: string) {
  switch (type.kind) {
    case "bool":
      if (typeof value === "boolean") return value;
      break;
    case "duration":
      return checkedNumber("int64", value, path);
    case "time":
    case "string":
      if (typeof value === "string" && value.isWellFormed()) return value;
      break;
    case "bytes":
      if (value instanceof Uint8Array) return new Uint8Array(value);
      throw new TypeError(`${path} must be a Uint8Array or null`);
    default:
      return checkedNumber(type.kind, value, path);
  }
  throw new TypeError(`${path} must be ${type.kind}`);
}

export function checkedObject(value: unknown, path: string, kind: "struct" | "map") {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${path} must be an object`);
  if (kind === "map") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype)
      throw new TypeError(`${path} must be a string-keyed record or null`);
  }
  return value as Record<string, unknown>;
}

export function checkedList(value: unknown, path: string, length?: number): readonly unknown[] {
  if (length !== undefined && (!Array.isArray(value) || value.length !== length))
    throw new TypeError(`${path} must have length ${length}`);
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array or null`);
  return value;
}
