import { expect, test } from "vitest";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { moduleSource } from "../../packages/go-content-mapper/dist/compiler/module-source.js";

test("the public esbuild plugin emits callable Go exports", () => {
  expect(goModulePlugin({ emitWorker() {} }).name).toBe("go-content-mapper");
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
