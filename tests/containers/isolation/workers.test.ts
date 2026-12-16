import { expect, test } from "vitest";
import { runtime } from "../support/runtime.ts";
const run = runtime();
for (const shm of [64, 256]) {
  for (const lanes of [1, 4]) {
    test("isolates four processes with " + lanes + " lanes on " + shm + " MiB", async () => {
      expect(await run("isolation", { shm, memory: 2, env: { LANES: String(lanes) } })).toContain(
        "afterStop",
      );
    });
  }
}
