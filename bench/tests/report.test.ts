import { parseGo } from "../core/go-output.ts";
import { describe, expect, test } from "vitest";
import { summarize, type Report } from "../core/report.ts";

const baseline: Report = {
  version: 1,
  revision: "abc",
  date: "2026-01-01",
  environment: { cpu: "fixture" },
  options: { rounds: 3 },
  samples: { "ts.add.ns": [3, 1, 2] },
};

describe("benchmark comparisons", () => {
  test("compares equal workloads and reports the median change", () => {
    const next = { ...baseline, revision: "def", samples: { "ts.add.ns": [1, 9, 1] } };
    expect(summarize(next, baseline)).toEqual([
      { metric: "ts.add.ns", n: 3, p50: 1, p95: 9, baseline: 2, delta: "-50.00%" },
    ]);
  });

  test("rejects empty, invalid or incomparable benchmark reports", () => {
    const cases: [Partial<Report>, string][] = [
      [{ environment: { cpu: "other" } }, "Cannot compare"],
      [{ options: { rounds: 4 } }, "Cannot compare"],
      [{ samples: {} }, "No benchmark samples"],
      [{ samples: { "ts.add.ns": [1] } }, "Sample count mismatch"],
      [{ samples: { "ts.add.ns": [NaN, 1, 2] } }, "Expected finite, nonnegative"],
    ];
    for (const [change, message] of cases) {
      expect(() => summarize({ ...baseline, ...change }, baseline)).toThrow(message);
    }
  });
});

test("reports p99 only for sufficiently sampled request latencies", () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);
  const short = summarize({ ...baseline, samples: { "prebuilt.add.ns": values.slice(1) } });
  expect(short[0].p99).toBeUndefined();
  const stats = summarize({
    ...baseline,
    samples: { "prebuilt.add.ns": values, "go.example.ns/op": values, "dev.build.ns": [1] },
  });
  expect(stats.map((s) => s.p99)).toEqual([undefined, undefined, 99]);
  expect(stats[0].p95).toBeUndefined();
});

test("parses Go metrics and refuses incomplete repetitions", () => {
  const line = "BenchmarkBinding/Add-12 100 2.5 ns/op 32 B/op 1 allocs/op";
  expect(parseGo(line, 1)["go.BenchmarkBinding/Add.ns/op"]).toEqual([2.5]);
  expect(() => parseGo(line, 2)).toThrow("Incomplete");
  expect(() => parseGo(line + " 1", 1)).toThrow("Incomplete");
  expect(() => parseGo(line.replace("2.5", "NaN"), 1)).toThrow("Invalid");
  expect(() => parseGo(line.replace("32 B", "-1 B"), 1)).toThrow("Invalid");
});

test("reports tail latency on request paths independently of local codecs", () => {
  const samples = Object.fromEntries(
    ["nativeReplay", "protobufClient", "requestEncode", "responseDecode"].map((stage) => [
      "stage." + stage + ".ns",
      Array.from({ length: 100 }, (_, i) => i + 1),
    ]),
  );
  expect(summarize({ ...baseline, samples }).map((s) => s.p99)).toEqual([99, 99, undefined, undefined]);
});
