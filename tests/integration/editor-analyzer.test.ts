import { join } from "node:path";
import { expect, test } from "vitest";
import { startAnalyzer } from "../../packages/go-content-mapper/dist/content-mapper/analyzer.js";
import { goProject } from "../support/go-project.js";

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
