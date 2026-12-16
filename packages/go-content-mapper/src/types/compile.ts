import { compileValue, type Codec } from "./codec.js";
import type { RuntimeRules, Signature, Value, ValueType } from "./signature.js";
import { checkedObject, Path, present } from "./validation.js";

type Slots = { value: ValueType }[];

function compileSlots(fields: Slots, rules: RuntimeRules) {
  const slots = fields.map(({ value }, index) => ({
    key: "field" + index,
    decode: compileValue(value, rules).decode,
  }));

  return (value: unknown, path: Path) => {
    const message = checkedObject(value, path);
    return slots.map(({ key, decode }, index) => {
      path.parts.push(index);
      const item = decode(present(message, key), path);
      path.parts.pop();
      return item;
    });
  };
}

// A oneof must distinguish an emitted null from a missing output. Only a
// single non-nullable value can occupy its own oneof field directly.
function compileOutput(fields: Slots, rules: RuntimeRules) {
  if (fields.length === 1 && !rules.nullable.includes(fields[0].value.kind)) {
    const { decode } = compileValue(fields[0].value, rules);
    return (value: unknown) => [decode(value, new Path(rules.maxDepth, "Go stream item"))];
  }
  const decode = compileSlots(fields, rules);
  return (value: unknown) => decode(value, new Path(rules.maxDepth, "Go stream item", 1));
}

function compileResult(result: Signature["result"], rules: RuntimeRules) {
  if (result.kind === "void") {
    return undefined;
  }
  if (result.kind === "tuple") {
    return compileSlots(result.fields, rules);
  }
  return compileValue(result, rules).decode;
}

export function compileSignature(
  { name, params, result, variadic, iterator }: Signature,
  rules: RuntimeRules,
) {
  const targets: { kind: "iterator" | "callback"; index: number; codecs: Codec[] }[] = [];
  const inputs: { codec: Codec; key: string; index: number; path: string }[] = [];
  const outputs: { argument?: number; decode: (value: unknown) => Value[] }[] = [];
  for (const [index, param] of params.entries()) {
    if (param.kind === "callback" || param.kind === "iterator") {
      const result = param.element;
      let codecs: Codec[] = [];
      if (result && result.kind !== "void") {
        const fields = result.kind === "tuple" ? result.fields : [{ value: result }];
        codecs = fields.map((f) => compileValue(f.value, rules));
      }
      targets.push({ kind: param.kind, index, codecs });
    }
    if (param.kind === "callback") {
      outputs.push({ argument: index, decode: compileOutput(param.fields ?? [], rules) });
    } else if (param.kind !== "iterator") {
      inputs.push({
        codec: compileValue(param, rules),
        key: "arg" + index,
        index,
        path: "argument " + (index + 1),
      });
    }
  }
  if (iterator) {
    outputs.push({ decode: compileOutput([{ value: iterator }], rules) });
  }
  const rest = variadic ? inputs.pop() : undefined;
  const fixed = params.length - (rest ? 1 : 0);
  const decodeResult = compileResult(result, rules);

  return {
    outputs,
    targets,
    encode(args: readonly unknown[]): Record<string, unknown> {
      if (args.length < fixed || (!rest && args.length > fixed)) {
        throw new TypeError(
          `${name} needs ${rest ? "at least " : ""}${fixed} argument${fixed === 1 ? "" : "s"}`,
        );
      }

      const path = new Path(rules.maxDepth);
      const message: Record<string, unknown> = {};

      for (const input of inputs) {
        path.root = input.path;
        message[input.key] = input.codec.encode(args[input.index], path);
      }

      if (rest) {
        // Go receives a nil slice when no variadic arguments were supplied.
        path.root = rest.path;
        const tail = args.length === fixed ? null : args.slice(fixed);
        message[rest.key] = rest.codec.encode(tail, path);
      }

      return message;
    },

    decode(value: unknown) {
      return decodeResult?.(
        value,
        new Path(rules.maxDepth, "Go worker result", result.kind === "tuple" ? 1 : 0),
      );
    },
  };
}
