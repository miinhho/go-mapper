import type { Sampling } from "./runner.ts";

// A sample is the per-operation mean for one batch. Keep the clock outside
// the inner loop so the timer does not dominate short codec operations.
export function measureBatch({ warmup, rounds }: Sampling, batch: number, operation: () => unknown) {
  const samples: number[] = [];
  for (let round = -warmup; round < rounds; round++) {
    const started = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) {
      operation();
    }
    const ns = Number(process.hrtime.bigint() - started) / batch;
    if (round >= 0) {
      samples.push(ns);
    }
  }
  return samples;
}
