import { expect, test } from "vitest";
import { full, runtime } from "../support/runtime.ts";
const run = runtime();
for (const shm of full ? [64, 256] : [64]) {
  for (const direction of ["forward", "callback", "return", "input"]) {
    test("handles " + direction + " transfers with " + shm + " MiB of shared memory", async () => {
      expect(await run("pressure", { shm, memory: 2, env: { DIRECTION: direction } })).toContain('"samples"');
    });
  }
}
test.runIf(full)("runs with half a CPU, 512 MiB of memory, 64 tasks and 64 descriptors", async () => {
  expect(
    await run("deployment", { cpu: 0.5, memory: 0.5, pids: 64, nofile: 64, env: { QUOTAS: "1" } }),
  ).toMatch(/ready$/);
});
