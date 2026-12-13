const defaults = { startup: 10_000, call: 10_000, shutdown: 4_000 };
export type Timeouts = typeof defaults;
export type TimeoutDefaults = Partial<Timeouts>;

function milliseconds(value: unknown, name: string) {
  // Node timers clamp values outside the signed 32-bit range to 1 ms.
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new Error(`${name} must be an integer from 1 to 2147483647 milliseconds`);
  }
  return value;
}

export function timeoutDefaults(input: unknown): TimeoutDefaults {
  if (input === undefined) {
    return {};
  }
  const name = "go-content-mapper.timeout";
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(name + " must be an object");
  }

  const result: TimeoutDefaults = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(defaults, key)) {
      throw new Error("Unknown setting " + name + "." + key);
    }
    result[key as keyof Timeouts] = milliseconds(value, name + "." + key);
  }
  return result;
}

export function resolveTimeouts(project: TimeoutDefaults = {}, env = process.env): Timeouts {
  const result = { ...defaults, ...project };
  for (const key of Object.keys(defaults) as (keyof Timeouts)[]) {
    const variable = "GO_MAPPER_" + key.toUpperCase() + "_TIMEOUT_MS";
    const value = env[variable];
    if (value !== undefined) {
      result[key] = milliseconds(/^\d+$/.test(value) ? Number(value) : NaN, variable);
    }
  }
  return result;
}
