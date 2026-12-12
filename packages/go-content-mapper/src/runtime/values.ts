import type { Signature, Value, ValueType } from "../contract.js";

export function prepareArguments(signature: Signature, args: readonly unknown[]): Value[] {
  if (args.length !== signature.params.length) {
    throw new TypeError(`${signature.name} needs ${signature.params.length} arguments`);
  }
  return signature.params.map((type, i) => prepareArgument(type, args[i], `argument ${i + 1}`));
}

export function prepareArgument(type: ValueType, value: unknown, path: string): Value {
  switch (type.kind) {
    case "int32":
      if (typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)
        return value;
      break;
    case "int":
    case "int64":
      if (typeof value === "bigint" && BigInt.asIntN(64, value) === value) return value;
      break;
    case "bool":
      if (typeof value === "boolean") return value;
      break;
    case "string":
      if (typeof value === "string" && value.isWellFormed()) return value;
      break;
    case "slice":
      if (value === null) return null;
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
