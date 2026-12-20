import { describe, expect, test } from "vitest";
import { relativeImports } from "../../../packages/go-content-mapper/src/build/imports.js";
import { registrationSource } from "../../../packages/go-content-mapper/src/build/registration.js";

test("only conflicting bindings for the same importer and specifier are ambiguous", () => {
  const first = { importer: "a/main.js", specifier: "./math.go", binding: "a.mjs" };
  const second = { importer: "b/main.js", specifier: "./math.go", binding: "b.mjs" };
  const source = registrationSource([first, second]);
  expect(source).toContain("a.mjs");
  expect(source).toContain("b.mjs");
  expect(registrationSource([second, first, first])).toBe(source);
  expect(() => registrationSource([first, { ...first, binding: "b.mjs" }])).toThrow(
    /Ambiguous Go import.*a\/main\.js.*math\.go/,
  );
});

describe("relativeImports", () => {
  test("read static, re-exported and dynamic literals with decoded escapes", async () => {
    expect(
      await relativeImports(String.raw`
 import { A } from "./a\x2ego";
 export { B } from "../b.go";
 await import("./c.go");
 import * as d from "./d.go";
 `),
    ).toEqual(["./a.go", "../b.go", "./c.go", "./d.go"]);
  });
  test("ignore computed specifiers, import.meta, bare packages, comments and strings", async () => {
    expect(
      await relativeImports(
        'import "node:fs"; /* import "./file.go" */ const s="./file.go"; import("./"+s); console.log(import.meta.url);',
      ),
    ).toEqual([]);
  });
});
