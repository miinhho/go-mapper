import { numericCheck } from "./numbers.js";
import type { Leaf, RuntimeRules, ScalarRule } from "./signature.js";

// A new path belongs to a single conversion, including reentrant calls from getters.
// Keep struct fields distinct from raw map keys and array indices. Format
// them only when a check fails so map traversals never stringify valid keys.
export class Path {
  private records = 0;
  private slots = 0;
  private bytes = 0;
  private nesting = 0;
  private limits: RuntimeRules | undefined;
  root: string;
  readonly parts: (string | number | bigint | boolean | { field: string })[] = [];

  readonly maxDepth: number;
  readonly offset: number;

  constructor(maxDepth: number, root = "", offset = 0) {
    this.maxDepth = maxDepth;
    this.root = root;
    this.offset = offset;
  }

  enterRecord(limits: RuntimeRules) {
    this.nesting++;
    this.limits = limits;
    this.records++;
    if (this.records > limits.maxRecursiveRecords) {
      throw new TypeError(`${this} exceeds ${limits.maxRecursiveRecords} recursive records`);
    }
  }

  leaveRecord() {
    this.nesting--;
    if (this.nesting === 0) {
      this.limits = undefined;
    }
  }

  entries(record: Record<string, unknown>): [string, unknown][] {
    if (!this.limits) {
      return Object.entries(record);
    }
    // Check the width before reading getters or allocating value pairs.
    const keys = Object.keys(record);
    this.countSlots(keys.length);
    return keys.map((key) => [key, record[key]]);
  }

  countSlots(size: number) {
    if (this.limits) {
      this.slots += size;
      if (this.slots > this.limits.maxRecursiveSlots) {
        throw new TypeError(`${this} exceeds ${this.limits.maxRecursiveSlots} fields and collection entries`);
      }
    }
  }

  countBytes(value: string | Uint8Array) {
    if (this.limits) {
      this.bytes += Buffer.byteLength(value);
      if (this.bytes > this.limits.maxRecursiveBytes) {
        throw new TypeError(`${this} exceeds ${this.limits.maxRecursiveBytes} bytes of text and binary data`);
      }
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
      } else if (typeof part === "bigint") {
        result += `[${part}n]`;
      } else {
        result += `[${JSON.stringify(typeof part === "object" ? part.field : part)}]`;
      }
    }

    return result;
  }
}

function checkedBool(value: unknown, path: Path) {
  if (typeof value !== "boolean") {
    throw new TypeError(`${path} must be bool`);
  }
  return value;
}

export function mapKeyCheck(kind: Leaf["kind"], rule: ScalarRule | undefined) {
  if (rule?.family === "boolean") {
    return checkedBool;
  }
  if (rule?.family === "integer") {
    return numericCheck(kind, rule);
  }
  throw new TypeError(`Unsupported Go map key ${kind}`);
}

export function scalarCheck(kind: Leaf["kind"], rule: ScalarRule | undefined) {
  if (!rule) {
    throw new TypeError(`Missing Go scalar rule for ${kind}`);
  }

  switch (rule.family) {
    case "boolean":
      return checkedBool;
    case "string":
      return (value: unknown, path: Path) => {
        if (typeof value !== "string" || !value.isWellFormed()) {
          throw new TypeError(`${path} must be ${kind}`);
        }

        path.countBytes(value);
        return value;
      };
    case "bytes":
      return (value: unknown, path: Path) => {
        if (!(value instanceof Uint8Array)) {
          throw new TypeError(`${path} must be a Uint8Array or null`);
        }

        path.countBytes(value);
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

  path.countBytes(key);
  return key;
}
