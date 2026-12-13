import { dictionary, list } from "./collections.js";
import type { Field, RuntimeRules, Value, ValueType } from "./signature.js";
import { checkedObject, present, scalarCheck, type Path } from "./validation.js";

// Each codec bridges one Go type and its protobuf initializer. A nullable
// codec uses field absence on the wire and explicit null in JavaScript.
export interface Codec {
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

function structure(fields: Field[], rules: RuntimeRules): Codec {
  const members = fields.map(({ name, value }, i) => ({
    name,
    wire: "field" + i,
    segment: { field: name },
    codec: compileValue(value, rules),
  }));

  return {
    encode(value, path) {
      const object = checkedObject(value, path);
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
      const fields = checkedObject(value, path);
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
