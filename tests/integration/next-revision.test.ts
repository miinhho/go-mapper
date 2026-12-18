import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import goLoader from "../../packages/go-content-mapper/dist/adapters/turbopack-loader.js";
import { compileImports } from "../../packages/go-content-mapper/dist/adapters/next/production.js";
import { goProject } from "../support/go-project.js";

test("Next checks the emitted constant revision even when no worker is needed", async () => {
  const { directory, put } = await goProject();
  const imports = join(directory, "imports");
  await mkdir(imports);
  const build = { imports, manifest: "bindings-test.json", worker: {} };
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
  const compile = () =>
    compileImports({ build, project: "tsconfig.json", isolate: [] }, directory, join(directory, "out"));
  await expect(compile()).resolves.toBeNull();
  await put("values/status.go", "package values\nconst Status = 43\n");
  await expect(compile()).rejects.toThrow("Go sources changed");
});
