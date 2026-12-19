import { expect, test } from "vitest";
import { runNode } from "../../support/process.js";

test("Go observes nullable collections and signed values before sending them back", () => {
  const result = runNode(["--import", "go-content-mapper/register", "tests/fixtures/roundtrip/run.ts"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
