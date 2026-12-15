import { API } from "typescript/sync";
import { expect, test } from "vitest";
import { relativeImports } from "../../packages/go-content-mapper/src/build/imports.js";
import { registrationSource } from "../../packages/go-content-mapper/src/build/registration.js";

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

test("read static, re-exported and dynamic literals with decoded escapes", () => {
  using api = new API();
  expect(
    relativeImports(
      api,
      "main.js",
      String.raw`
 import { A } from "./a\x2ego";
 export { B } from "../b.go";
 await import("./c.go");
 import * as d from "./d.go";
 `,
    ),
  ).toEqual(["./a.go", "../b.go", "./c.go", "./d.go"]);
});
test("read literal template imports and skip interpolated paths", () => {
  using api = new API();
  expect(relativeImports(api, "main.js", "import(`./tpl.go`); import(`./${name}.go`);")).toEqual([
    "./tpl.go",
  ]);
});

test("ignore JSDoc imports and CommonJS calls in emitted JavaScript", () => {
  using api = new API();
  expect(
    relativeImports(
      api,
      "main.js",
      `
    /** @type {import("./missing.go").Thing} */
    const t = {};
    /** @import {Foo} from "./type.go" */
    export const q = 2;
    require("./ignored.go");
    export { Add } from "./math.go";
  `,
    ),
  ).toEqual(["./math.go"]);
});

test("ignore computed specifiers, import.meta, bare packages, comments and strings", () => {
  using api = new API();
  expect(
    relativeImports(
      api,
      "main.js",
      'import "node:fs"; /* import "./file.go" */ const s="./file.go"; import("./"+s); console.log(import.meta.url);',
    ),
  ).toEqual([]);
});
