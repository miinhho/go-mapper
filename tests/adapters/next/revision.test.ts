import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import goLoader from "../../../packages/go-content-mapper/dist/adapters/turbopack-loader.js";
import {
  compileImports,
  registerImport,
} from "../../../packages/go-content-mapper/dist/adapters/next/production.js";
import { analyzeBundle } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import { goProject } from "../../support/go-project.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn<typeof fs.rename>(fs.rename) };
});

test("Next accepts a denied rename only when another loader published the same revision", async () => {
  const { directory } = await goProject();
  const imports = join(directory, "imports");
  await mkdir(imports);
  const build = { imports, prefix: "a".repeat(32), manifest: "bindings-test.json", worker: {} };
  const revision = analyzeBundle(join(directory, "api.go"));
  const register = () => registerImport(build, revision);
  const denied = Object.assign(new Error("rename denied"), { code: "EPERM" });
  vi.mocked(rename).mockRejectedValueOnce(denied);
  await expect(register()).rejects.toBe(denied);
  expect(await readdir(imports)).toEqual([]);

  const first = await register();
  const files = await readdir(imports);
  expect(files).toHaveLength(1);
  const path = join(imports, files[0]);
  vi.mocked(rename).mockRejectedValueOnce(denied);
  await expect(register()).resolves.toBe(first);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(revision);

  const failure = Object.assign(new Error("I/O failure"), { code: "EIO" });
  vi.mocked(rename).mockRejectedValueOnce(failure);
  await expect(register()).rejects.toBe(failure);

  await writeFile(path, "incomplete");
  vi.mocked(rename).mockRejectedValueOnce(denied);
  await expect(register()).rejects.toBe(denied);
  expect(await readFile(path, "utf8")).toBe("incomplete");
  expect(await readdir(imports)).toEqual(files);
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
