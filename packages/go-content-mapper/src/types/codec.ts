import type { Field, RuntimeRules, Value, ValueType } from "./signature.js";
import { checkedList, checkedObject, scalarCheck, type Path } from "./validation.js";

// Each codec bridges one Go type and its protobuf initializer. A nullable
// codec uses field absence on the wire and explicit null in JavaScript.
interface Codec {
  nullable?: boolean;
  encode(value: unknown, path: Path): unknown;
  decode(value: unknown, path: Path): Value;
}

function nullable(inner: Codec): Codec {
  return {
    nullable: true,
    encode: (value, path) => (value === null ? undefined : inner.encode(value, path)),
    decode: (value, path) => (value === undefined ? null : inner.decode(value, path)),
  };
}

// Proto2 scalar defaults are inherited. Only own values denote presence.
function present(message: Record<string, unknown>, key: string) {
  return Object.hasOwn(message, key) ? message[key] : undefined;
}

function structure(fields: Field[], rules: RuntimeRules): Codec {
  const members = fields.map(({ name, value }, i) => ({
    name,
    wire: "field" + i,
    segment: { field: name },
    codec: compileValue(value, rules),
  }));
  return {
    encode(value, path) {
      const object = checkedObject(value, path, "struct");
      const result: Record<string, unknown> = {};

      for (const { name, wire, segment, codec } of members) {
        path.parts.push(segment);
        if (!Object.hasOwn(object, name)) {
          throw new TypeError(`${path} is required`);
        }
        result[wire] = codec.encode(object[name], path);
        path.parts.pop();
      }

      return result;
    },
    decode(value, path) {
      const fields = checkedObject(value, path, "struct");
      return Object.fromEntries(
        members.map(({ name, wire, segment, codec }) => {
          path.parts.push(segment);
          const result = codec.decode(present(fields, wire), path);
          path.parts.pop();
          return [name, result];
        }),
      );
    },
  };
}

function list(element: Codec, length?: number): Codec {
  // Protobuf repeated elements cannot be absent. The wrapper's optional
  // field preserves nil elements separately from empty collections.
  const encode = element.nullable
    ? (value: unknown, path: Path) => ({ field0: element.encode(value, path) })
    : element.encode;
  const decode = element.nullable
    ? (value: unknown, path: Path) =>
        element.decode(present(checkedObject(value, path, "struct"), "field0"), path)
    : element.decode;
  return {
    encode(value, path) {
      const items = checkedList(value, path, length);
      const values: unknown[] = [];
      const size = items.length;

      for (let i = 0; i < size; i++) {
        path.parts.push(i);
        if (!Object.hasOwn(items, i)) {
          throw new TypeError(`${path} is required`);
        }

        values.push(encode(items[i], path));
        path.parts.pop();
      }

      return { values };
    },
    decode(value, path) {
      const items = checkedList(checkedObject(value, path, "struct").values, path, length);
      return items.map((item, i) => {
        path.parts.push(i);
        const result = decode(item, path);
        path.parts.pop();
        return result;
      });
    },
  };
}

function dictionary(element: Codec): Codec {
  return {
    encode(value, path) {
      const entries = Object.entries(checkedObject(value, path, "map"));
      return {
        values: entries.map(([key, item]) => {
          if (!key.isWellFormed()) {
            throw new TypeError(`${path} has an invalid string key`);
          }

          path.parts.push(key);
          const field0 = element.encode(item, path);
          path.parts.pop();
          return { field0, field1: key };
        }),
      };
    },
    decode(value, path) {
      const entries = checkedList(checkedObject(value, path, "struct").values, path);
      return Object.fromEntries(
        entries.map((item) => {
          const entry = checkedObject(item, path, "struct");
          const key = present(entry, "field1");
          if (typeof key !== "string") {
            throw new TypeError(`${path} has an invalid string key`);
          }

          path.parts.push(key);
          const result = element.decode(present(entry, "field0"), path);
          path.parts.pop();
          return [key, result];
        }),
      );
    },
  };
}

export function compileValue(type: ValueType, rules: RuntimeRules): Codec {
  const codec = compileRequired(type, rules);
  return rules.nullable.includes(type.kind) ? nullable(codec) : codec;
}

function compileRequired(type: ValueType, rules: RuntimeRules): Codec {
  switch (type.kind) {
    case "pointer":
      return compileValue(type.element, rules);
    case "map":
      return dictionary(compileValue(type.element, rules));
    case "slice":
      return list(compileValue(type.element, rules));
    case "array":
      return list(compileValue(type.element, rules), type.length);
    case "struct":
      return structure(type.fields ?? [], rules);
    default: {
      const check = scalarCheck(type.kind, rules.scalars[type.kind]);
      return { encode: check, decode: check };
    }
  }
}
