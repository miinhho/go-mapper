import type { Signature, Value, ValueType } from "../types/signature.js";
import {
  checkedLeaf,
  checkedObject,
  checkedList,
  nullable,
  normalizeArguments,
} from "../types/validation.js";

// Produce a detached protobuf initializer before the first await. Do not copy
// the entire validated object just to traverse it again for encoding.
export function prepareArguments(signature: Signature, args: readonly unknown[]): Record<string, unknown> {
  const values = normalizeArguments(signature, args);
  const input: Record<string, unknown> = {};
  for (const [index, type] of signature.params.entries())
    input["arg" + index] = encode(type, values[index], "argument " + (index + 1));
  return input;
}

function encode(type: ValueType, value: unknown, path: string): unknown {
  if (value === null && nullable(type)) return undefined;
  switch (type.kind) {
    case "pointer":
      return encode(type.element, value, path);
    case "map": {
      const entries = Object.entries(checkedObject(value, path, "map"));
      return {
        values: entries.map(([key, item]) => {
          if (!key.isWellFormed()) throw new TypeError(`${path} has an invalid string key`);
          return { field0: encode(type.element, item, `${path}[${JSON.stringify(key)}]`), field1: key };
        }),
      };
    }
    case "slice":
    case "array": {
      const items = checkedList(value, path, type.kind === "array" ? type.length : undefined);
      const wrap = nullable(type.element);
      const values: unknown[] = [];
      const length = items.length;
      for (let i = 0; i < length; i++) {
        const element = encode(type.element, items[i], `${path}[${i}]`);
        values[i] = wrap ? { field0: element } : element;
      }
      return { values };
    }
    case "struct": {
      const fields = checkedObject(value, path, "struct");
      const result: Record<string, unknown> = {};
      for (const [i, field] of (type.fields ?? []).entries()) {
        const property = path + "." + field.name;
        if (!Object.hasOwn(fields, field.name)) throw new TypeError(`${property} is required`);
        result["field" + i] = encode(field.value, fields[field.name], property);
      }
      return result;
    }
    default:
      return checkedLeaf(type, value, path);
  }
}

// Proto2 scalar defaults may be inherited. Only an explicitly present value
// distinguishes a pointer to zero or an empty buffer from nil.
export function present(message: object, key: string): unknown {
  return Object.hasOwn(message, key) ? (message as Record<string, unknown>)[key] : undefined;
}

export function decodeResult(type: ValueType, value: unknown): Value;
export function decodeResult(type: Signature["result"], value: unknown): Value | undefined;
export function decodeResult(type: Signature["result"], value: unknown): Value | undefined {
  if (type.kind === "void") return undefined;
  if (value === undefined && nullable(type)) return null;
  switch (type.kind) {
    case "pointer":
      return decodeResult(type.element, value);
    case "map":
    case "array":
    case "slice": {
      if (
        value === null ||
        typeof value !== "object" ||
        !("values" in value) ||
        !Array.isArray(value.values)
      ) {
        throw new TypeError("Invalid slice returned by Go worker");
      }
      if (type.kind === "map")
        return Object.fromEntries(
          value.values.map((entry) => [entry.field1, decodeResult(type.element, present(entry, "field0"))]),
        );
      if (type.kind === "array" && value.values.length !== type.length)
        throw new TypeError("Invalid array length returned by Go worker");
      return value.values.map((item) =>
        decodeResult(type.element, nullable(type.element) ? present(item, "field0") : item),
      );
    }
    case "struct": {
      if (value === null || typeof value !== "object")
        throw new TypeError("Invalid structure returned by Go worker");
      const fields = value as Record<string, unknown>;
      return Object.fromEntries(
        (type.fields ?? []).map(({ name, value: member }, i) => [
          name,
          decodeResult(member, present(fields, "field" + i)),
        ]),
      );
    }
    default:
      return checkedLeaf(type, value, "Go worker result");
  }
}
