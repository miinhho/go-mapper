import { numericRules } from "./rules.generated.js";

export type NumericKind = keyof typeof numericRules;
type PrimitiveOf<Rule> = Rule extends {
  family: "integer";
  bits: 64;
}
  ? bigint
  : number;
export type Primitive<K extends NumericKind> = PrimitiveOf<(typeof numericRules)[K]>;

function checker(rule: (typeof numericRules)[NumericKind]) {
  if (rule.family === "float") {
    if (rule.bits === 64) return (value: unknown) => (typeof value === "number" ? value : undefined);
    return (value: unknown) => {
      if (typeof value !== "number") return;
      const rounded = Math.fround(value);
      if (Number.isFinite(value) && (!Number.isFinite(rounded) || (value !== 0 && rounded === 0))) return;
      return rounded;
    };
  }
  if (rule.bits === 64) {
    const narrow = rule.unsigned ? BigInt.asUintN : BigInt.asIntN;
    return (value: unknown) =>
      typeof value === "bigint" && narrow(rule.bits, value) === value ? value : undefined;
  }
  const limit = 2 ** (rule.unsigned ? rule.bits : rule.bits - 1);
  const min = rule.unsigned ? 0 : -limit;
  return (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value < limit ? value : undefined;
}

const checks = Object.fromEntries(
  Object.entries(numericRules).map(([kind, rule]) => [kind, checker(rule)]),
) as Record<NumericKind, ReturnType<typeof checker>>;

export function numericCheck<K extends NumericKind>(kind: K) {
  if (!Object.hasOwn(checks, kind)) throw new TypeError("Unknown numeric type " + kind);
  const check = checks[kind];
  return (value: unknown, path: { toString(): string }): Primitive<K> => {
    const result = check(value);
    if (result === undefined) throw new TypeError(`${path} must be ${kind}`);
    return result as Primitive<K>;
  };
}
