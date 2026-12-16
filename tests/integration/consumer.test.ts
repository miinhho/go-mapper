import { rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test("the packed runtime exposes only the binding used by generated imports", async () => {
  const { put, run, tsc } = await consumer();
  await put(
    "src/api.ts",
    `import { strictEqual } from "node:assert";
import * as runtime from "go-content-mapper/runtime";
strictEqual(typeof runtime.bindPrebuilt, "function");
// @ts-expect-error The esbuild adapter resolves the bundled binding internally.
runtime.bindBundled;
console.log(Object.keys(runtime).join(","));`,
  );
  tsc("--noEmit");
  expect(run(["src/api.ts"])).toBe("bindPrebuilt");
});

test("the packed mapper uses the native analyzer and falls back on other hosts", async () => {
  const { directory, put, tsc } = await consumer();
  await put("src/api.go", "package api\nfunc Value() int32 { return 42 }\n");
  await put(
    "src/main.ts",
    `import { Value } from "./api.go";
const n: number = await Value();
// @ts-expect-error A missing return type must not silently become any.
const invalid: string = await Value();`,
  );
  const checkedFiles = () => tsc("--noEmit", "--listFiles").replaceAll("\\", "/");
  const tools = join(directory, "node_modules/go-content-mapper/dist/go");
  const source = join(tools, "cmd");
  const host = join(tools, "bin");
  await rename(source, source + "-hidden");
  expect(checkedFiles()).toContain("/src/main.ts");
  await rename(source + "-hidden", source);
  await rename(host, host + "-hidden");
  expect(checkedFiles()).toContain("/src/main.ts");
});

test("a packed mapper runs outside the checkout with replacements and a Go workspace", async () => {
  const { put, mod, read, dev, tsc } = await consumer();
  const project = mod + "\nrequire example.org/lib v0.0.0\nreplace example.org/lib => ./lib\n";
  await put("go.mod", project);
  await put("lib/go.mod", "module example.org/lib\n\ngo 1.26.0\n");
  await put("lib/lib.go", "package lib\nconst Offset=12\n");
  await put(
    "src/internal/calc/value.go",
    'package calc\nimport "example.org/lib"\nfunc Value(n int32) int32 {return n+lib.Offset}\n',
  );
  await put("src/main.ts", 'import {Value} from "./internal/calc/value.go"; console.log(await Value(30));');
  tsc("--noEmit");
  expect(dev()).toBe("42");
  expect(await read("go.mod")).toBe(project);
  const work = "go 1.26.0\nuse .\nreplace example.org/lib => ./other\n";
  await put("other/go.mod", "module example.org/lib\n\ngo 1.26.0\n");
  await put("other/lib.go", "package lib\nconst Offset=1\n");
  await put("go.work", work);
  expect(dev()).toBe("31");
  expect(await read("go.work")).toBe(work);
  expect(await read("go.mod")).toBe(project);
});
