import { expect, test } from "vitest";
import { decode, encode } from "@jridgewell/sourcemap-codec";
import { linkImports } from "../../packages/go-content-mapper/dist/cli/imports.js";

test("only literal ESM references change and map columns track multiple edits", async () => {
  const input = 'import "./a.go"; await import("./b.go"); console.log("./a.go");';
  const source = JSON.stringify({
    version: 3,
    mappings: encode([[[0], [input.indexOf("await")], [input.indexOf("console")]]]),
  });
  const result = await linkImports(
    input + "\n//# sourceMappingURL=data:application/json;base64," + Buffer.from(source).toString("base64"),
    (name) => name + ".mjs",
  );
  expect(result?.code).toContain('import "./a.go.mjs"; await import("./b.go.mjs"); console.log("./a.go");');
  const decoded = Buffer.from(result!.code.split("base64,")[1], "base64").toString();
  expect(decoded).toEqual(result!.updateMap(source));
  expect(decode(JSON.parse(decoded).mappings)).toEqual([
    [[0], [result!.code.indexOf("await")], [result!.code.indexOf("console")]],
  ]);
});

test("computed imports, import.meta, comments and ordinary strings are left alone", async () => {
  expect(
    await linkImports(
      '/* import "./file.go" */ const s="./file.go"; import("./"+s); console.log(import.meta.url);',
      () => "wrong",
    ),
  ).toBeUndefined();
});
