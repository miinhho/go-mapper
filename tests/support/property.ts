// Keep CI replayable. Manual runs may explore a different seed and budget.
export const sampling = {
  seed: Number(process.env.FC_SEED ?? 167),
  numRuns: Number(process.env.FC_RUNS ?? 100),
};

if (!Number.isSafeInteger(sampling.seed) || !Number.isSafeInteger(sampling.numRuns) || sampling.numRuns < 1) {
  throw new Error("Expected an integer FC_SEED and a positive integer FC_RUNS");
}
