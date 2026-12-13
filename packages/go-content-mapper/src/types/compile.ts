import { compileValue } from "./codec.js";
import type { RuntimeRules, Signature } from "./signature.js";
import { Path } from "./validation.js";

export function compileSignature({ name, params, result, variadic }: Signature, rules: RuntimeRules) {
  const inputs = params.map((param, i) => ({
    codec: compileValue(param, rules),
    key: "arg" + i,
    path: "argument " + (i + 1),
  }));
  const rest = variadic ? inputs.pop() : undefined;
  const fixed = inputs.length;
  const output = result.kind === "void" ? undefined : compileValue(result, rules);

  return {
    encode(args: readonly unknown[]): Record<string, unknown> {
      if (args.length < fixed || (!rest && args.length > fixed)) {
        throw new TypeError(
          `${name} needs ${rest ? "at least " : ""}${fixed} argument${fixed === 1 ? "" : "s"}`,
        );
      }

      const path = new Path();
      const message: Record<string, unknown> = {};

      for (let i = 0; i < fixed; i++) {
        const input = inputs[i];
        path.root = input.path;
        message[input.key] = input.codec.encode(args[i], path);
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
      return output?.decode(value, new Path("Go worker result"));
    },
  };
}
