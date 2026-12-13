export type NumericRule =
  | { family: "integer"; bits: number; unsigned?: boolean }
  | { family: "float"; bits: number };

function float32(value: unknown) {
  if (typeof value !== "number") {
    return;
  }

  const rounded = Math.fround(value);

  // Go permits NaN and infinities. Reject only a finite value that
  // overflows or a nonzero value that would silently round to zero.
  if (Number.isFinite(value) && (!Number.isFinite(rounded) || (value !== 0 && rounded === 0))) {
    return;
  }

  return rounded;
}

function integer(bits: number, unsigned = false) {
  if (bits === 64) {
    const narrow = unsigned ? BigInt.asUintN : BigInt.asIntN;
    return (value: unknown) =>
      typeof value === "bigint" && narrow(bits, value) === value ? value : undefined;
  }

  if (bits !== 8 && bits !== 16 && bits !== 32) {
    throw new TypeError(`Unsupported Go integer width ${bits}`);
  }

  const limit = 2 ** (unsigned ? bits : bits - 1);
  const min = unsigned ? 0 : -limit;

  return (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value < limit ? value : undefined;
}

function checker(rule: NumericRule) {
  if (rule.family === "integer") {
    return integer(rule.bits, rule.unsigned);
  }

  switch (rule.bits) {
    case 32:
      return float32;
    case 64:
      return (value: unknown) => (typeof value === "number" ? value : undefined);
    default:
      throw new TypeError(`Unsupported Go float width ${rule.bits}`);
  }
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
