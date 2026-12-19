import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startAnalyzer } from "../../../packages/go-content-mapper/dist/content-mapper/analyzer.js";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("editor, runtime analysis and worker select the same cgo-tagged declarations", async () => {
  const { directory, put } = await goProject();
  const api = "package fixture\nfunc Echo(value selected) selected { return value }\n";
  await put("api.go", api);
  await put("helper.go", "//go:build cgo\n\npackage fixture\ntype selected = int64\n");
  await put("disabled.go", "//go:build !cgo\n\npackage fixture\ntype selected = string\n");
  await put("entry.ts", 'import { Echo } from "./api.go";\nconsole.log(String(await Echo(42n)));\n');

  vi.stubEnv("CGO_ENABLED", "0");
  try {
    const session = startAnalyzer();
    try {
      expect(await session.transform(join(directory, "api.go"), api)).toMatchObject({
        text: expect.stringContaining("Echo(value: bigint)"),
      });
    } finally {
      session.close();
    }

    const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("42");
  } finally {
    vi.unstubAllEnvs();
  }
});

test("a single analyzer handles siblings, diagnostics, edits and discarded overlays", async () => {
  const { directory, api, put, helper } = await goProject();
  const session = startAnalyzer();
  const transform = (name: string, content: string) => session.transform(join(directory, name), content);
  try {
    const saved = await transform("api.go", api);
    expect(saved).toMatchObject({
      text: expect.stringContaining('Echo(value: import("./helper.go").Number)'),
    });
    expect(await transform("helper.go", helper())).toMatchObject({
      text: expect.stringContaining('= $go.Numeric<"int32", _$Mode>'),
    });
    expect(await transform("api.go", "package fixture\nfunc (")).toMatchObject({ error: expect.any(String) });
    expect(await transform("api.go", api.replaceAll("Number", "int64"))).toMatchObject({
      text: expect.stringContaining("Echo(value: bigint)"),
    });
    expect(await transform("api.go", api)).toEqual(saved);
    await put("helper.go", helper("int64"));
    expect(await transform("helper.go", helper("int64"))).toMatchObject({
      text: expect.stringContaining('= $go.Numeric<"int64", _$Mode>'),
    });
    await put("extra.go", "package fixture\nfunc PID() int32 {return 0}");
    expect(await transform("api.go", api)).toMatchObject({ error: expect.stringContaining("redeclared") });
    await put("extra.go", "package fixture\n");
    expect(await transform("api.go", api)).toEqual(saved);
  } finally {
    session.close();
  }
});
