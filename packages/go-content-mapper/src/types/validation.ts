import { numericCheck } from "./numbers.js";
import type { Leaf } from "./signature.js";

// A new path belongs to a single conversion, including reentrant calls from getters.
// Delay formatting array indices until a check actually fails.
export class Path {
  readonly parts: (string | number)[] = [];
  toString() {
    return this.parts.map((part) => (typeof part === "number" ? `[${part}]` : part)).join("");
  }
}

export function scalarCheck(kind: Leaf["kind"]) {
  switch (kind) {
    case "bool":
      return (value: unknown, path: Path) => {
        if (typeof value !== "boolean") throw new TypeError(`${path} must be bool`);
        return value;
      };
    case "time":
    case "string":
      return (value: unknown, path: Path) => {
        if (typeof value !== "string" || !value.isWellFormed())
          throw new TypeError(`${path} must be ${kind}`);
        return value;
      };
    case "bytes":
      return (value: unknown, path: Path) => {
        if (!(value instanceof Uint8Array)) throw new TypeError(`${path} must be a Uint8Array or null`);
        return new Uint8Array(value);
      };
    default:
      return numericCheck(kind === "duration" ? "int64" : kind);
  }
}

export function checkedObject(value: unknown, path: Path, kind: "struct" | "map") {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${path} must be an object`);
  if (kind === "map") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype)
      throw new TypeError(`${path} must be a string-keyed record or null`);
  }
  return value as Record<string, unknown>;
}

export function checkedList(value: unknown, path: Path, length?: number): readonly unknown[] {
  if (length !== undefined && (!Array.isArray(value) || value.length !== length))
    throw new TypeError(`${path} must have length ${length}`);
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array or null`);
  return value;
}
