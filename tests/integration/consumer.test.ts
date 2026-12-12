import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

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
