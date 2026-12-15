import { dictionary, keyedMap, list } from "./collections.js";
import { dynamic } from "./dynamic.js";
import type { Field, RuntimeRules, Value, ValueType } from "./signature.js";
import { checkedObject, mapKeyCheck, present, scalarCheck, type Path } from "./validation.js";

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

function structure(fields: Field[], compile: (type: ValueType) => Codec, limits?: RuntimeRules): Codec {
  const members = fields.map(({ name, value }, i) => ({
    name,
    wire: "field" + i,
    segment: { field: name },
    codec: compile(value),
  }));

  return {
    encode(value, path) {
      path.checkDepth();
      if (limits) {
        path.enterRecord(limits);
      }
      path.countSlots(members.length);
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

      if (limits) {
        path.leaveRecord();
      }
      return result;
    },

    decode(value, path) {
      path.checkDepth();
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
  const active = new Map<number, Codec>();
  function compile(type: ValueType): Codec {
    const codec = required(type);
    return rules.nullable.includes(type.kind) ? nullable(codec) : codec;
  }

  function required(type: ValueType): Codec {
    switch (type.kind) {
      case "dynamic":
        return dynamic(rules);
      case "ref": {
        const record = active.get(type.ref);
        if (!record) {
          throw new TypeError(`Unknown Go struct reference ${type.ref}`);
        }
        return record;
      }
      case "pointer":
        return compile(type.element);
      case "map": {
        const element = compile(type.element);
        const kind = type.key.kind;
        return kind === "string" || kind === "jsonNumber"
          ? dictionary(element)
          : keyedMap(mapKeyCheck(kind, rules.scalars[kind]), element);
      }
      case "slice":
        return list(compile(type.element));
      case "array":
        return list(compile(type.element), type.length);
      case "struct": {
        if (type.ref === undefined) {
          return structure(type.fields ?? [], compile);
        }
        // Let child codecs close over the parent before linking its fields.
        active.set(type.ref, {
          encode: (value, path) => record.encode(value, path),
          decode: (value, path) => record.decode(value, path),
        });
        const record = structure(type.fields ?? [], compile, rules);
        active.delete(type.ref);
        return record;
      }
      default: {
        const check = scalarCheck(type.kind, rules.scalars[type.kind]);
        return { encode: check, decode: check };
      }
    }
  }
  return compile(type);
}
