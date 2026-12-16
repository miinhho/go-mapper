import { expect, test } from "vitest";
import { runtime, full } from "../support/runtime.ts";
const run = runtime();
test("cancels queued and active calls, loses a worker, then shares one replacement", async () => {
  expect(
    await run("recovery", {
      env: { GO_MAPPER_CONCURRENCY: "2", CYCLES: full ? "5" : "1", SATURATE: full ? "1" : "0" },
    }),
  ).toContain("afterRestart");
});
test.runIf(full)("a worker with an active listener exits after its parent dies", async () => {
  expect(await run("parent")).toContain("after");
});
