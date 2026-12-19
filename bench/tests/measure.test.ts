import { expect, test, vi } from "vitest";
import { measureBatch } from "../core/measure.ts";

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
