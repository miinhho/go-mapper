import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

export interface Report {
  version: number;
  revision: string;
  date: string;
  environment: Record<string, string | number>;
  options: Record<string, string | number>;
  samples: Record<string, number[]>;
}

function stats(samples: number[], requests: boolean) {
  if (!samples.length || samples.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error("Expected finite, nonnegative benchmark samples");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];
  return {
    n: sorted.length,
    p50: percentile(0.5),
    p95: sorted.length > 1 ? percentile(0.95) : undefined,
    p99: requests && sorted.length >= 100 ? percentile(0.99) : undefined,
  };
}

export function summarize(report: Report, baseline?: Report) {
  const names = Object.keys(report.samples).sort();
  if (!names.length) {
    throw new Error("No benchmark samples");
  }
  if (
    baseline &&
    (report.version !== baseline.version ||
      !isDeepStrictEqual(report.environment, baseline.environment) ||
      !isDeepStrictEqual(report.options, baseline.options) ||
      !isDeepStrictEqual(names, Object.keys(baseline.samples).sort()))
  ) {
    throw new Error("Cannot compare different environments, parameters or benchmark suites");
  }

  return names.map((metric) => {
    const requests =
      /^(?:(dev|prebuilt|connect|shared)\.(add|int32x1024|bytes64KiB|nested|addConcurrent8)|stage\.(nodeHttpReplay|adapterReplay|connectClient))\.ns$/.test(
        metric,
      );
    const current = stats(report.samples[metric], requests);
    if (!baseline) {
      return { metric, ...current };
    }
    const before = stats(baseline.samples[metric], requests);
    if (before.n !== current.n) {
      throw new Error("Sample count mismatch for " + metric);
    }
    const delta = before.p50 ? ((current.p50 / before.p50 - 1) * 100).toFixed(2) + "%" : "n/a";
    return { metric, ...current, baseline: before.p50, delta };
  });
}

export function compare(before: string, after: string) {
  if (!before || !after) {
    throw new Error("Use make bench-compare BASE=<before.json> CURRENT=<after.json>");
  }
  const read = (path: string): Report => JSON.parse(readFileSync(path, "utf8"));
  console.table(summarize(read(after), read(before)));
}
