import { compileValue } from "./codec.js";
import type { RuntimeRules, Signature } from "./signature.js";
import { checkedObject, Path, present } from "./validation.js";

function compileResult(result: Signature["result"], rules: RuntimeRules) {
  if (result.kind === "void") {
    return undefined;
  }

  if (result.kind !== "tuple") {
    return compileValue(result, rules).decode;
  }

  const slots = result.fields.map(({ value }, index) => ({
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

export function compileSignature({ name, params, result, variadic, stream }: Signature, rules: RuntimeRules) {
  const callback = stream?.callback;
  const inputs = params.map((param, i) => {
    // The callback occupies a TypeScript argument but has no request field.
    const index = callback !== undefined && i >= callback ? i + 1 : i;
    return {
      codec: compileValue(param, rules),
      key: "arg" + i,
      index,
      path: "argument " + (index + 1),
    };
  });
  const rest = variadic ? inputs.pop() : undefined;
  const fixed = inputs.length + (callback === undefined ? 0 : 1);
  const decodeItem = stream && compileValue(stream.item, rules).decode;
  const decodeResult = compileResult(result, rules);

  return {
    encode(args: readonly unknown[]): Record<string, unknown> {
      if (args.length < fixed || (!rest && args.length > fixed)) {
        throw new TypeError(
          `${name} needs ${rest ? "at least " : ""}${fixed} argument${fixed === 1 ? "" : "s"}`,
        );
      }

      const path = new Path();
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

    decodeItem: decodeItem && ((value: unknown) => decodeItem(value, new Path("Go stream item"))),

    decode(value: unknown) {
      return decodeResult?.(value, new Path("Go worker result"));
    },
  };
}
