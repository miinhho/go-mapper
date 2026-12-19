import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import goLoader from "../../../packages/go-content-mapper/dist/adapters/turbopack-loader.js";
import {
  compileImports,
  registerImport,
} from "../../../packages/go-content-mapper/dist/adapters/next/production.js";
import { analyzeBundle } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import { goProject } from "../../support/go-project.js";

test("Next loaders publish a complete registration only once per Go revision", async () => {
  const { directory, put, api } = await goProject();
  const imports = join(directory, "imports");
  await mkdir(imports);
  const build = { imports, prefix: "a".repeat(32), manifest: "bindings-test.json", worker: {} };
  const file = join(directory, "api.go");
  const revision = analyzeBundle(file);
  const register = () => registerImport(build, revision);
  const duplicate = analyzeBundle(file);
  const [first, second] = await Promise.all([register(), registerImport(build, duplicate)]);
  expect(first).toBe(second);
  const files = await readdir(imports);
  expect(files).toHaveLength(1);
  const path = join(imports, files[0]);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(revision);

  const original = await stat(path, { bigint: true });
  await register();
  expect((await stat(path, { bigint: true })).ino).toBe(original.ino);

  await writeFile(path, "incomplete");
  await expect(register()).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(path, "utf8")).toBe("incomplete");
  expect(await readdir(imports)).toEqual(files);

  await put("api.go", api + "\nfunc Updated() int { return 42 }\n");
  await registerImport(build, analyzeBundle(file));
  expect(await readdir(imports)).toHaveLength(2);
});

test("Next checks the emitted constant revision even when no worker is needed", async () => {
  const { directory, put } = await goProject();
  const imports = join(directory, "imports");
  await mkdir(imports);
  const build = { imports, prefix: "a".repeat(32), manifest: "bindings-test.json", worker: {} };
  const resourcePath = join(directory, "values/status.go");
  await put("values/status.go", "package values\nconst Status = 42\n");
  const source = await goLoader.call({
    resourcePath,
    resourceQuery: "",
    getOptions: () => ({ build }),
    addDependency() {},
    addContextDependency() {},
  });
  const query = source.match(/\?go-mapper-binding=[a-f0-9]{64}/)?.[0];
  if (!query) {
    throw new Error("Missing constant revision marker");
  }
  const key = await goLoader.call({
    resourcePath,
    resourceQuery: query,
    getOptions: () => ({ marker: true }),
    addDependency() {},
    addContextDependency() {},
  });
  await put("out/static/status.gomarker", key);
  const compile = () => compileImports(build, [], directory, join(directory, "out"));
  await expect(compile()).resolves.toBeNull();
  await put("values/status.go", "package values\nconst Status = 43\n");
  await expect(compile()).rejects.toThrow("Go sources changed");
});
