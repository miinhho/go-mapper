import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { build as bundle } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test("constant-only imports work without a worker and refresh on rebuild", async () => {
  const { directory, put, run, tsc, dev, build } = await consumer();
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import * as status from "./status.go";
const first: 0 = status.Pending;
const second: 1 = status.Active;
const max: 18446744073709551615n = status.Max;
const next: status.State = 42;
const label: status.Label = "custom";
export const state = status.Active;
assert.equal(first, 0);
assert.equal(second, 1);
assert.equal(max, 18446744073709551615n);
assert.equal("private" in status, false);
assert.equal(status.Escaped, "a\\"b\\nc");
assert.match(status.Unknown.unsupportedGoExport, /unsupported/);
console.log(status.Current);`,
  );
  for (const current of ["pending", "active"]) {
    await put(
      "src/status.go",
      `package status
type State int32
type Label string
const (
  Pending State = iota
  Active
  private
)
const Max uint64 = 1<<64 - 1
const Current Label = "${current}"
const Escaped = "a\\"b\\nc"
const Unknown = 1i
`,
    );
    tsc("--declaration");
    expect(dev()).toBe(current);
    build();
    const files = await readdir(join(directory, "dist/.go"));
    expect(files.some((file) => file.startsWith("worker-"))).toBe(false);
    expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe(current);
    await bundle({
      absWorkingDir: directory,
      entryPoints: ["src/main.ts"],
      platform: "node",
      format: "esm",
      bundle: true,
      outdir: "bundle",
      plugins: [goModulePlugin()],
    });
    expect(await readdir(join(directory, "bundle"))).toEqual(["main.js"]);
    expect(run(["bundle/main.js"])).toBe(current);
  }
});
