import { compileValue, type Codec } from "./codec.js";
import type { Result, RuntimeRules, Signature, Value, ValueType } from "./signature.js";
import { checkedList, checkedObject, Path, present } from "./validation.js";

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

type EncodeReply = (value: unknown) => Record<string, unknown>;

export type OperationSpec =
  | { kind: "iterator"; index: number; encode: EncodeReply }
  | {
      kind: "callback" | "yield";
      index: number;
      encode?: EncodeReply;
      output: string;
      decode(value: unknown): Value[];
    };

function compileReply(reply: Result, root: string, rules: RuntimeRules): EncodeReply {
  if (reply.kind !== "tuple") {
    const { encode } = compileValue(reply, rules);
    return (value) => ({ field0: encode(value, new Path(rules.maxDepth, root)) });
  }
  const slots = reply.fields.map(({ value }, index) => ({
    key: "field" + index,
    encode: compileValue(value, rules).encode,
  }));
  return (value) => {
    const path = new Path(rules.maxDepth, root, 1);
    const values = checkedList(value, path, slots.length);
    const message: Record<string, unknown> = {};
    for (const [index, slot] of slots.entries()) {
      path.parts.push(index);
      message[slot.key] = slot.encode(values[index], path);
      path.parts.pop();
    }
    return message;
  };
}

function compileOutput(
  kind: "callback" | "yield",
  index: number,
  fields: Slots,
  rules: RuntimeRules,
  reply?: Result,
): OperationSpec {
  const decode = compileSlots(fields, rules);
  return {
    kind,
    index,
    encode: reply && compileReply(reply, "callback result", rules),
    output: "Output" + index,
    decode: (value) => decode(value, new Path(rules.maxDepth, "Go stream item", 1)),
  };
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
  const targets: OperationSpec[] = [];
  const inputs: { codec: Codec; key: string; index: number; path: string }[] = [];
  for (const [index, param] of params.entries()) {
    if (param.kind === "iterator") {
      targets.push({ kind: "iterator", index, encode: compileReply(param.element, "iterator item", rules) });
    } else if (param.kind === "callback") {
      targets.push(compileOutput("callback", index, param.fields ?? [], rules, param.element));
    } else {
      inputs.push({
        codec: compileValue(param, rules),
        key: "arg" + index,
        index,
        path: "argument " + (index + 1),
      });
    }
  }
  if (iterator) {
    targets.push(compileOutput("yield", params.length, [{ value: iterator }], rules));
  }
  const rest = variadic ? inputs.pop() : undefined;
  const fixed = params.length - (rest ? 1 : 0);
  const decodeResult = compileResult(result, rules);

  return {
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
