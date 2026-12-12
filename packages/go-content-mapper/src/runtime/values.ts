import { checkedNumber } from "./numbers.js";
import type { Signature, Value, ValueType } from "../contract.js";

export function prepareArguments(signature: Signature, args: readonly unknown[]): Value[] {
  if (signature.variadic) {
    const fixed = signature.params.length - 1;
    if (args.length < fixed) throw new TypeError(`${signature.name} needs at least ${fixed} arguments`);
    args = [...args.slice(0, fixed), args.length === fixed ? null : args.slice(fixed)];
  }
  if (args.length !== signature.params.length) {
    throw new TypeError(`${signature.name} needs ${signature.params.length} arguments`);
  }
  return signature.params.map((type, i) => prepareArgument(type, args[i], `argument ${i + 1}`));
}

export function prepareArgument(type: ValueType, value: unknown, path: string): Value {
  switch (type.kind) {
    default:
      return checkedNumber(type.kind, value, path);
    case "bool":
      if (typeof value === "boolean") return value;
      break;
    case "string":
      if (typeof value === "string" && value.isWellFormed()) return value;
      break;
    case "pointer":
      return value === null ? null : prepareArgument(type.element, value, path);
    case "bytes":
      if (value === null) return null;
      if (value instanceof Uint8Array) return new Uint8Array(value);
      throw new TypeError(`${path} must be a Uint8Array or null`);
    case "map":
      if (value === null) return null;
      if (
        typeof value !== "object" ||
        (Object.getPrototypeOf(value) !== null && Object.getPrototypeOf(value) !== Object.prototype)
      )
        throw new TypeError(`${path} must be a string-keyed record or null`);
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          if (!key.isWellFormed()) throw new TypeError(`${path} has an invalid string key`);
          return [key, prepareArgument(type.element, item, `${path}[${JSON.stringify(key)}]`)];
        }),
      );
    case "array":
    case "slice":
      if (type.kind === "slice" && value === null) return null;
      if (type.kind === "array" && (!Array.isArray(value) || value.length !== type.length))
        throw new TypeError(`${path} must have length ${type.length}`);
      if (Array.isArray(value)) {
        const items: Value[] = [];
        const length = value.length;
        for (let i = 0; i < length; i += 1) {
          items.push(prepareArgument(type.element, value[i], `${path}[${i}]`));
        }
        return items;
      }
      throw new TypeError(`${path} must be an array or null`);
    case "struct":
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const fields = value as Record<string, unknown>;
        return Object.fromEntries(
          (type.fields ?? []).map(({ name, value: member }) => {
            const property = `${path}.${name}`;
            if (!Object.hasOwn(fields, name)) throw new TypeError(`${property} is required`);
            return [name, prepareArgument(member, fields[name], property)];
          }),
        );
      }
      throw new TypeError(`${path} must be an object`);
  }
  throw new TypeError(`${path} must be ${type.kind}`);
}
