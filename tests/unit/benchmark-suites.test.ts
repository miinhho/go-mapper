import { expect, test, vi } from "vitest";
import { measureBatch } from "../../bench/core/measure.ts";
import { selectSuites } from "../../bench/suites/index.ts";

test("default workloads exclude the dedicated IPC builds", () => {
  const expected = ["go", "scheduling", "ts", "integration", "groups"].flatMap(selectSuites);
  expect(selectSuites("all")).toEqual(expected);
  expect(selectSuites("ipc-trace")[0].options).toEqual(selectSuites("ipc")[0].options);
  expect(() => selectSuites("constructor")).toThrow("Unknown suite");
});

test("codec batches run warmups without recording them", () => {
  const operation = vi.fn<() => void>();
  const samples = measureBatch({ rounds: 3, warmup: 2 }, 4, operation);
  expect(operation).toHaveBeenCalledTimes(20);
  expect(samples).toHaveLength(3);
  expect(samples.every(Number.isFinite)).toBe(true);
});
