import type { Report } from "./report.ts";

export function parseGo(output: string, count: number): Report["samples"] {
  const samples: Report["samples"] = {};
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("Benchmark")) {
      continue;
    }
    const [name, , ...metrics] = line.trim().split(/\s+/);
    if (!metrics.length || metrics.length % 2 !== 0) {
      throw new Error("Incomplete Go benchmark row: " + name);
    }
    for (let i = 0; i < metrics.length; i += 2) {
      const metric = "go." + name.replace(/-\d+$/, "") + "." + metrics[i + 1];
      const value = Number(metrics[i]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("Invalid Go benchmark sample: " + metric);
      }
      (samples[metric] ??= []).push(value);
    }
  }
  if (!Object.keys(samples).length || Object.values(samples).some((values) => values.length !== count)) {
    throw new Error("Incomplete Go benchmark output");
  }
  return samples;
}
