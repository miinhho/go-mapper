import { describe, expect, test } from "vitest";
import { runtime } from "../support/runtime.ts";

describe.each([
  { major: 24, distribution: "Ubuntu 26.04" },
  { major: 26, distribution: "Debian 13" },
])("Node $major on $distribution", ({ major, distribution }) => {
  const run = runtime("node:" + major + "-trixie-slim", distribution === "Ubuntu 26.04");
  test("runs the prebuilt API on Linux x64", async () => {
    expect(await run("deployment")).toContain("v" + major + ".");
  });
});
