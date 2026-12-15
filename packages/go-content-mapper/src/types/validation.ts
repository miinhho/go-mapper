import { numericCheck } from "./numbers.js";
import type { Leaf, ScalarRule } from "./signature.js";

// A new path belongs to a single conversion, including reentrant calls from getters.
// Keep struct fields distinct from raw map keys and array indices. Format
// them only when a check fails so map traversals never stringify valid keys.
export class Path {
  private records = 0;
  root: string;
  readonly parts: (string | number | { field: string })[] = [];

  readonly maxDepth: number;
  readonly offset: number;

  constructor(maxDepth: number, root = "", offset = 0) {
    this.maxDepth = maxDepth;
    this.root = root;
    this.offset = offset;
  }

  countRecord(limit: number) {
    this.records++;
    if (this.records > limit) {
      throw new TypeError(`${this} exceeds ${limit} recursive records`);
    }
  }

  checkDepth() {
    if (this.parts.length - this.offset >= this.maxDepth) {
      throw new TypeError(`${this} exceeds ${this.maxDepth} levels of nesting`);
    }
  }

  toString() {
    let result = this.root;

    for (const part of this.parts) {
      if (typeof part === "object" && /^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u.test(part.field)) {
        result += "." + part.field;
      } else {
        result += `[${JSON.stringify(typeof part === "object" ? part.field : part)}]`;
      }
    }

    return result;
  }
}

export function scalarCheck(kind: Leaf["kind"], rule: ScalarRule | undefined) {
  if (!rule) {
    throw new TypeError(`Missing Go scalar rule for ${kind}`);
  }

  switch (rule.family) {
    case "boolean":
      return (value: unknown, path: Path) => {
        if (typeof value !== "boolean") {
          throw new TypeError(`${path} must be bool`);
        }

        return value;
      };
    case "string":
      return (value: unknown, path: Path) => {
        if (typeof value !== "string" || !value.isWellFormed()) {
          throw new TypeError(`${path} must be ${kind}`);
        }

        return value;
      };
    case "bytes":
      return (value: unknown, path: Path) => {
        if (!(value instanceof Uint8Array)) {
          throw new TypeError(`${path} must be a Uint8Array or null`);
        }

        return new Uint8Array(value);
      };
    case "integer":
    case "float":
      return numericCheck(kind, rule);
    default:
      throw new TypeError(`Unknown Go scalar rule for ${kind}`);
  }
}

export function checkedObject(value: unknown, path: Path) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${path} must be an object`);
  }

  return value as Record<string, unknown>;
}

export function checkedMap(value: unknown, path: Path) {
  const map = checkedObject(value, path);
  const proto = Object.getPrototypeOf(map);
  if (proto !== null && proto !== Object.prototype) {
    throw new TypeError(`${path} must be a string-keyed record or null`);
  }

  return map;
}

export function checkedList(value: unknown, path: Path, length?: number): readonly unknown[] {
  if (length !== undefined && (!Array.isArray(value) || value.length !== length)) {
    throw new TypeError(`${path} must have length ${length}`);
  }
  if (!Array.isArray(value)) {
    throw new TypeError(`${path} must be an array or null`);
  }

  return value;
}

// Proto2 scalar defaults are inherited. Only own values denote presence.
export function present(message: Record<string, unknown>, key: string) {
  return Object.hasOwn(message, key) ? message[key] : undefined;
}

export function checkedKey(key: unknown, path: Path): string {
  if (typeof key !== "string" || !key.isWellFormed()) {
    throw new TypeError(`${path} has an invalid string key`);
  }

  return key;
}
