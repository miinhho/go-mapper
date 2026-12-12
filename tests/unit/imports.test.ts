import { expect, test } from "vitest";
import { relativeImports } from "../../packages/go-content-mapper/dist/build/imports.js";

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
