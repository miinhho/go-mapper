import { expect, test } from "vitest";
import { moduleSource } from "../../packages/go-content-mapper/src/compiler/module-source.js";

function loadModule(source: string) {
  return import("data:text/javascript," + encodeURIComponent(source));
}

test("generated functions forward the selected name and arguments", async () => {
  const contents = moduleSource(
    { names: ["Read", "Write"] },
    {
      imports: "const bind = () => async (name, args) => [name, ...args];",
      expression: "bind()",
    },
  );
  const api = await loadModule(contents);
  await expect(api.Read()).resolves.toEqual(["Read"]);
  await expect(api.Write(0, null, "x")).resolves.toEqual(["Write", 0, null, "x"]);
});

test("non-callable exports retain their diagnosis without loading a worker", async () => {
  const contents = moduleSource({ names: [], unsupported: [{ name: "Clock", reason: "no mapped fields" }] });
  const api = await loadModule(contents);
  expect(api.Clock).toStrictEqual({ unsupportedGoExport: "no mapped fields" });
  expect(Object.isFrozen(api.Clock)).toBe(true);
});
