import { compileValue } from "./codec.js";
import type { RuntimeRules, Signature } from "./signature.js";
import { Path } from "./validation.js";

export function compileSignature({ name, params, result, variadic }: Signature, rules: RuntimeRules) {
  const inputs = params.map((param, i) => ({
    codec: compileValue(param, rules),
    key: "arg" + i,
    path: "argument " + (i + 1),
  }));
  const fixed = inputs.length - (variadic ? 1 : 0);
  const output = result.kind === "void" ? undefined : compileValue(result, rules);

  return {
    encode(args: readonly unknown[]): Record<string, unknown> {
      if (variadic ? args.length < fixed : args.length !== fixed) {
        throw new TypeError(
          `${name} needs ${variadic ? "at least " : ""}${fixed} argument${fixed === 1 ? "" : "s"}`,
        );
      }

      const path = new Path();
      const message: Record<string, unknown> = {};

      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i];
        path.root = input.path;
        const value = i < fixed ? args[i] : args.length === fixed ? null : args.slice(fixed);
        message[input.key] = input.codec.encode(value, path);
      }

      return message;
    },
    decode(value: unknown) {
      if (!output) {
        return undefined;
      }

      const path = new Path();
      path.root = "Go worker result";
      return output.decode(value, path);
    },
  };
}
