import { expect, test } from "vitest";
import { runtime } from "../support/runtime.ts";
const run = runtime();
test("reuses a worker across bursts, large payloads and listener lifetimes", async () => {
  const short = process.env.CONTAINER_PROFILE === "short";
  const env = {
    ROUNDS: process.env.CONTAINER_ROUNDS || (short ? "10" : "100"),
    PARALLEL: process.env.CONTAINER_CONCURRENCY || (short ? "8" : "32"),
    BYTES: process.env.CONTAINER_BYTES || "2097152",
  };
  expect(await run("endurance", { shm: 256, env })).toContain('"remainingTimers":0');
}, 300_000);
