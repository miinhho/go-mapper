import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { root } from "../support/process.js";

test("a packed consumer imports a versioned Go dependency and preserves its exported fields", async () => {
  const { put, mod, read, dev, build, run, tsc } = await consumer();
  // Use the repository's pinned module and checksums, without a local replace directive.
  const dependency = "golang.org/x/mod";
  const { Version, Sum, GoModSum } = JSON.parse(
    execFileSync("go", ["list", "-m", "-json", dependency], { cwd: root, encoding: "utf8" }),
  );
  const manifest = `${mod}\nrequire ${dependency} ${Version}\n`;
  const checksums = `${dependency} ${Version} ${Sum}\n${dependency} ${Version}/go.mod ${GoModSum}\n`;
  await put("go.mod", manifest);
  await put("go.sum", checksums);
  await put(
    "src/releases.go",
    `package releases

import (
    "golang.org/x/mod/module"
    "golang.org/x/mod/semver"
)

func Canonical(m module.Version) module.Version {
    m.Version = semver.Canonical(m.Version)
    return m
}
`,
  );
  await put(
    "src/main.ts",
    `import { Canonical } from "./releases.go";
const release = await Canonical({ Path: "example.org/lib", Version: "v1.2" });
const path: string = release.Path;
const version: string = release.Version;
const local = await Canonical({ Path: path, Version: "" });
if (false) {
  // @ts-expect-error omitempty affects JSON serialization only
  await Canonical({ Path: path });
  // @ts-expect-error a module version is a string
  await Canonical({ Path: path, Version: 42 });
  // @ts-expect-error inferred result fields are typed
  const invalid: number = release.Version;
}
console.log(JSON.stringify([path, version, local.Version]));
`,
  );
  const expected = ["example.org/lib", "v1.2.0", ""];
  tsc();
  expect(JSON.parse(dev())).toEqual(expected);
  expect(await read("go.sum")).toBe(checksums);

  // Resolving a dependency in workspace mode normally writes missing
  // checksums to go.work.sum. The mapper must keep those writes private.
  await put("go.work", "go 1.26.0\nuse .\n");
  await put("go.sum", "");
  await put("go.work.sum", "");
  build();
  expect(JSON.parse(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"]))).toEqual(expected);
  expect(await read("go.mod")).toBe(manifest);
  expect(await read("go.sum")).toBe("");
  expect(await read("go.work.sum")).toBe("");
});
