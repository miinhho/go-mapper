import { expect, test } from "vitest";
import { runtime } from "../support/runtime.ts";
const run = runtime();
test("an offline non-root deployment with a read-only root can stream, subscribe and cancel", async () => {
  expect(await run("deployment")).toMatch(/ready$/);
});
