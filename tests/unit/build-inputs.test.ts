import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { build } from "esbuild";
import { API } from "typescript/sync";
import { test, onTestFinished, expect } from "vitest";
import { goModulePlugin } from "../../packages/go-content-mapper/src/adapters/esbuild.js";
import { projectInputs } from "../../packages/go-content-mapper/src/build/inputs.js";
import { discover } from "../../packages/go-content-mapper/src/build/imports.js";

async function fixture(config: object) {
  const api = new API();
  onTestFinished(() => api.close());
  const dir = await mkdtemp(join(tmpdir(), "mapper-inputs-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "tsconfig.json");
  const out = join(dir, "dist");
  const rootDir = join(dir, "src");
  await mkdir(out);
  await mkdir(rootDir);
  await writeFile(project, JSON.stringify(config));
  await writeFile(join(rootDir, "main.ts"), "");
  await writeFile(join(out, "main.js"), 'import "./helper.js";');
  return { api, dir, rootDir, out, project };
}

test("esbuild file assets named like workers do not pull in the native addon", async () => {
  const { dir, rootDir } = await fixture({});
  await writeFile(join(rootDir, "main.ts"), 'export { default as url } from "./data.bin";');
  await writeFile(join(rootDir, "data.bin"), "asset");
  const { outputFiles } = await build({
    absWorkingDir: dir,
    entryPoints: ["src/main.ts"],
    bundle: true,
    format: "esm",
    outdir: "dist",
    loader: { ".bin": "file" },
    assetNames: "worker-[hash]",
    plugins: [goModulePlugin()],
    write: false,
  });
  expect(outputFiles.map((file) => basename(file.path)).sort()).toEqual([
    "main.js",
    expect.stringMatching(/^worker-.*\.bin$/),
  ]);
});

test("allowJs resolves a JavaScript helper's Go import relative to its source", async () => {
  const { api, dir, out, rootDir } = await fixture({
    compilerOptions: { allowJs: true },
    files: ["src/main.ts"],
  });
  await writeFile(join(rootDir, "helper.js"), 'import "./calc.go";');
  await writeFile(join(out, "helper.js"), 'import "./calc.go";');
  const { imports, bindings } = await discover(api, projectInputs(api, { project: dir }));
  expect(imports).toMatchObject([{ importer: "helper.js", specifier: "./calc.go" }]);
  expect(bindings.get(imports[0].binding)).toBe("src/calc.go");
});

test.each([
  ["main.cjs", "main.cts", 'require("./calc.go");'],
  [
    "main.js",
    "main.ts",
    'Object.defineProperty(exports, "__esModule", { value: true }); require("./calc.go");',
  ],
])("rejects CommonJS Go imports in %s", async (name, source, code) => {
  const { api, out, rootDir, project } = await fixture({ files: ["src/" + source] });
  await writeFile(join(rootDir, source), 'import "./calc.go";');
  const output = join(out, name);
  await writeFile(output, code);
  await expect(discover(api, projectInputs(api, { project }))).rejects.toThrow(
    "Go imports require Node ESM output: " + output,
  );
});

test("explicit root resolves ambiguous layouts", async () => {
  const { api, dir, rootDir, project } = await fixture({ include: ["**/*.ts"] });
  await writeFile(join(dir, "main.ts"), "");
  expect(() => projectInputs(api, { project })).toThrow(/Ambiguous/);
  expect([...projectInputs(api, { project, rootDir }).files.values()]).toEqual([join(rootDir, "main.ts")]);
});
test("resolves inherited paths and exclusions relative to the base config", async () => {
  const { api, dir, rootDir, out, project } = await fixture({ extends: "./config/base.json" });
  await mkdir(join(dir, "config"));
  await writeFile(
    join(dir, "config/base.json"),
    JSON.stringify({
      compilerOptions: { rootDir: "../src", outDir: "../dist" },
      include: ["../src/**/*.ts"],
      exclude: ["../src/stale.ts"],
    }),
  );
  await writeFile(join(rootDir, "stale.ts"), "");
  await writeFile(join(out, "stale.js"), 'import "./missing.go";');
  const inputs = projectInputs(api, { project });
  expect([...inputs.entries]).toEqual([join(out, "main.js")]);
  expect((await discover(api, inputs)).imports).toEqual([]);
});

test("discovers emitted imports without running configured content mappers", async () => {
  const { api, project, out } = await fixture({
    contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
  });
  await writeFile(join(out, "main.js"), 'import "./calc.go";');
  const { imports } = await discover(api, projectInputs(api, { project }));
  expect(imports).toMatchObject([{ importer: "main.js", specifier: "./calc.go" }]);
});

test("reports an invalid tsconfig before scanning emitted files", async () => {
  const { api, project } = await fixture({
    contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    compilerOptions: { allowJs: "yes" },
  });
  expect(() => projectInputs(api, { project })).toThrow(/TS\d+.*allowJs/);
});

test("follow transitive imports, excluding orphaned outputs", async () => {
  const { api, out, rootDir, project } = await fixture({ files: ["src/main.ts"] });
  for (const name of ["helper", "unused"]) {
    await writeFile(join(rootDir, name + ".ts"), "");
    await writeFile(join(out, name + ".js"), 'export * from "./calc.go";');
  }
  const { imports } = await discover(api, projectInputs(api, { project }));
  expect(imports).toMatchObject([{ importer: "helper.js", specifier: "./calc.go" }]);
});
test("matches standard TypeScript extensions before custom SWC output extensions", async () => {
  const { api, out, rootDir, project } = await fixture({ include: ["src/**/*"] });
  await writeFile(join(rootDir, "main.mts"), "");
  await writeFile(join(rootDir, "main.cts"), "");
  await writeFile(join(out, "main.mjs"), "");
  await writeFile(join(out, "main.cjs"), "");

  const { files } = projectInputs(api, { project });
  expect(files.get(join(out, "main.js"))).toBe(join(rootDir, "main.ts"));
  expect(files.get(join(out, "main.mjs"))).toBe(join(rootDir, "main.mts"));
  expect(files.get(join(out, "main.cjs"))).toBe(join(rootDir, "main.cts"));
});

test("only reports excluded ambiguous files reached by an emitted import", async () => {
  const { api, dir, out, rootDir, project } = await fixture({ files: ["src/main.ts"] });
  await writeFile(join(rootDir, "unused.ts"), "");
  await writeFile(join(dir, "unused.ts"), "");
  await writeFile(join(out, "unused.js"), 'import "./missing.go";');

  const inputs = projectInputs(api, { project });
  expect((await discover(api, inputs)).imports).toEqual([]);
  await writeFile(join(out, "main.js"), 'import "./unused.js";');
  await expect(discover(api, inputs)).rejects.toThrow(/Ambiguous sources/);
});
