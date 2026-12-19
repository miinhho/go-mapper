import { expect, test, vi } from "vitest";
import { runGo } from "../../../bench/suites/go.ts";
import { measureBatch } from "../../../bench/core/measure.ts";
import { selectSuites } from "../../../bench/suites/index.ts";

vi.mock("../../../bench/suites/go.ts", () => ({ runGo: vi.fn<typeof runGo>(() => ({})) }));

test("Go suites run distinct workloads", async () => {
  await selectSuites("go")[0].run();
  await selectSuites("scheduling")[0].run();
  expect(vi.mocked(runGo).mock.calls).toEqual([["go"], ["scheduling"]]);
});

test("default workloads exclude the dedicated IPC builds", () => {
  const expected = ["go", "scheduling", "ts", "integration", "groups"].flatMap(selectSuites);
  expect(selectSuites("all")).toEqual(expected);
  expect(selectSuites("ipc-trace")[0].options).toEqual(selectSuites("ipc")[0].options);
  expect(() => selectSuites("constructor")).toThrow("Unknown suite");
});

test("codec batches run warmups without recording them", () => {
  let now = 100n;
  using _clock = vi.spyOn(process.hrtime, "bigint").mockImplementation(() => now);
  let calls = 0;
  const samples = measureBatch({ rounds: 3, warmup: 2 }, 4, () => {
    calls++;
    now += calls <= 8 ? 50n : 7n;
  });
  expect(calls).toBe(20);
  expect(samples).toEqual([7, 7, 7]);
});
