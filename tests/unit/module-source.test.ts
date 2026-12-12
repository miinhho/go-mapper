import { expect, test } from "vitest";
import { moduleSource } from "../../packages/go-content-mapper/dist/compiler/module-source.js";

test("the module source wraps callable Go exports", () => {
  const contents = moduleSource(
    { names: ["Read"] },
    {
      imports: 'import { bind } from "./binding.js";',
      expression: "bind()",
    },
  );
  expect(contents).toContain('export const Read = (...args) => call("Read", args);');
});

test("non-callable exports retain their diagnosis without loading a worker", () => {
  const contents = moduleSource({ names: [], unsupported: [{ name: "Clock", reason: "no mapped fields" }] });
  expect(contents).toContain('unsupportedGoExport: "no mapped fields"');
  expect(contents).not.toContain("const call");
});
