export type NumericRule =
  | { family: "integer"; bits: number; unsigned?: boolean }
  | { family: "float"; bits: number };

function checker(rule: NumericRule) {
  const { bits } = rule;
  if (rule.family === "float") {
    if (bits === 64) {
      return (value: unknown) => (typeof value === "number" ? value : undefined);
    }

    return (value: unknown) => {
      if (typeof value !== "number") {
        return;
      }

      const rounded = Math.fround(value);
      if (Number.isFinite(value) && (!Number.isFinite(rounded) || (value !== 0 && rounded === 0))) {
        return;
      }

      return rounded;
    };
  }
  if (bits === 64) {
    const narrow = rule.unsigned ? BigInt.asUintN : BigInt.asIntN;
    return (value: unknown) =>
      typeof value === "bigint" && narrow(bits, value) === value ? value : undefined;
  }

  const limit = 2 ** (rule.unsigned ? bits : bits - 1);
  const min = rule.unsigned ? 0 : -limit;
  return (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value < limit ? value : undefined;
}

export function numericCheck(kind: string, rule: NumericRule) {
  const check = checker(rule);
  return (value: unknown, path: { toString(): string }) => {
    const result = check(value);
    if (result === undefined) {
      throw new TypeError(`${path} must be ${kind}`);
    }

    return result;
  };
}
