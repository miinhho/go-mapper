import { expect, test } from "vitest";
import { summarize, type Report } from "../../bench/report.ts";

const baseline: Report = {
  version: 1,
  revision: "abc",
  date: "2026-01-01",
  environment: { cpu: "fixture" },
  options: { rounds: 3 },
  samples: { "ts.add.ns": [3, 1, 2] },
};

test("compares equal workloads and reports the median change", () => {
  const next = { ...baseline, revision: "def", samples: { "ts.add.ns": [1, 9, 1] } };
  expect(summarize(next, baseline)).toEqual([
    { metric: "ts.add.ns", n: 3, p50: 1, p95: 9, baseline: 2, delta: "-50.00%" },
  ]);
});

test("rejects empty, invalid or incomparable benchmark reports", () => {
  const cases: Partial<Report>[] = [
    { environment: { cpu: "other" } },
    { options: { rounds: 4 } },
    { samples: {} },
    { samples: { "ts.add.ns": [1] } },
    { samples: { "ts.add.ns": [NaN, 1, 2] } },
  ];
  for (const change of cases) {
    expect(() => summarize({ ...baseline, ...change }, baseline)).toThrow();
  }
});
