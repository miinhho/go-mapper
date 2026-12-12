const bounds = {
  int8: [-128, 127],
  int16: [-32768, 32767],
  int32: [-2147483648, 2147483647],
  uint8: [0, 255],
  uint16: [0, 65535],
  uint32: [0, 4294967295],
} as const;

type SmallInteger = keyof typeof bounds;
type WideInteger = "int" | "uint" | "int64" | "uint64";
export type NumericKind = SmallInteger | WideInteger | "float32" | "float64";
export type Primitive<K extends NumericKind> = K extends WideInteger ? bigint : number;
export function checkedNumber<K extends NumericKind>(kind: K, value: unknown, path: string): Primitive<K> {
  let valid = false;
  switch (kind) {
    case "int":
    case "int64":
      valid = typeof value === "bigint" && BigInt.asIntN(64, value) === value;
      break;
    case "uint":
    case "uint64":
      valid = typeof value === "bigint" && BigInt.asUintN(64, value) === value;
      break;
    case "float32":
      if (typeof value === "number") {
        const rounded = Math.fround(value);
        valid = !Number.isFinite(value) || (Number.isFinite(rounded) && (value === 0 || rounded !== 0));
        value = rounded;
      }
      break;
    case "float64":
      valid = typeof value === "number";
      break;
    default: {
      const [min, max] = bounds[kind as SmallInteger];
      valid = typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
    }
  }
  if (!valid) throw new TypeError(`${path} must be ${kind}`);
  return value as Primitive<K>;
}
