const defaultConcurrency = 32;
const defaults = { startup: 10_000, call: 10_000, shutdown: 4_000 };
export type Timeouts = typeof defaults;
export type WorkerDefaults = Partial<Timeouts> & { stream?: number | false; concurrency?: number };

export function concurrency(value: unknown, name = "go-content-mapper.concurrency") {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 128) {
    throw new RangeError(name + " must be an integer from 1 to 128");
  }
  return value;
}

function milliseconds(value: unknown, name: string) {
  // Node timers clamp values outside the signed 32-bit range to 1 ms.
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 2_147_483_647) {
    throw new Error(`${name} must be an integer from 1 to 2147483647 milliseconds`);
  }
  return value;
}

export function timeoutDefaults(input: unknown, scope: "project" | "call" = "project"): WorkerDefaults {
  if (input === undefined) {
    return {};
  }
  const name = scope === "project" ? "go-content-mapper.timeout" : "withOptions.timeout";
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(name + " must be an object");
  }

  const result: WorkerDefaults = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "stream") {
      result.stream = value === false ? false : milliseconds(value, name + ".stream");
      continue;
    }
    if (scope === "call" ? key !== "call" : !Object.hasOwn(defaults, key)) {
      throw new Error("Unknown setting " + name + "." + key);
    }
    result[key as keyof Timeouts] = milliseconds(value, name + "." + key);
  }
  return result;
}

export function resolveWorkerSettings(project: WorkerDefaults = {}, env = process.env) {
  const result = { ...defaults, ...project, concurrency: project.concurrency ?? defaultConcurrency };
  for (const key of [...Object.keys(defaults), "stream"] as (keyof Timeouts | "stream")[]) {
    const variable = "GO_MAPPER_" + key.toUpperCase() + "_TIMEOUT_MS";
    const value = env[variable];
    if (value !== undefined) {
      result[key] = milliseconds(/^\d+$/.test(value) ? Number(value) : NaN, variable);
    }
  }
  const limit = env.GO_MAPPER_CONCURRENCY;
  if (limit !== undefined) {
    result.concurrency = concurrency(/^\d+$/.test(limit) ? Number(limit) : NaN, "GO_MAPPER_CONCURRENCY");
  }
  return result;
}
