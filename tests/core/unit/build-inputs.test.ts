import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { build } from "esbuild";
import { describe, expect, onTestFinished, test } from "vitest";
import { goModulePlugin } from "../../../packages/go-content-mapper/src/adapters/esbuild.js";
import { projectInputs } from "../../../packages/go-content-mapper/src/build/inputs.js";
import { discover } from "../../../packages/go-content-mapper/src/build/imports.js";

async function fixture(config: object) {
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
  return { dir, rootDir, out, project };
}

test("esbuild file assets named like workers do not pull in the native addon", async () => {
  const { dir, rootDir } = await fixture({});
  await writeFile(join(rootDir, "main.ts"), 'export { default as url } from "./data.exe";');
  await writeFile(join(rootDir, "data.exe"), "asset");
  const { outputFiles } = await build({
    absWorkingDir: dir,
    entryPoints: ["src/main.ts"],
    bundle: true,
    format: "esm",
    outdir: "dist",
    loader: { ".exe": "file" },
    assetNames: "worker-[hash]",
    plugins: [goModulePlugin()],
    write: false,
  });
  expect(outputFiles.map((file) => basename(file.path)).sort()).toEqual([
    "main.js",
    expect.stringMatching(/^worker-[A-Z0-9]{8}\.exe$/),
  ]);
});

test("allowJs resolves a JavaScript helper's Go import relative to its source", async () => {
  const { dir, out, rootDir } = await fixture({ compilerOptions: { allowJs: true }, files: ["src/main.ts"] });
  await writeFile(join(rootDir, "helper.js"), 'import "./calc.go";');
  await writeFile(join(out, "helper.js"), 'import "./calc.go";');
  const { imports, bindings } = await discover(projectInputs({ project: dir }));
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
  const { out, rootDir, project } = await fixture({ files: ["src/" + source] });
  await writeFile(join(rootDir, source), 'import "./calc.go";');
  const output = join(out, name);
  await writeFile(output, code);
  await expect(discover(projectInputs({ project }))).rejects.toThrow(
    "Go imports require Node ESM output: " + output,
  );
});

describe("mapping emitted files to sources", () => {
  test("explicit root resolves ambiguous layouts", async () => {
    const { dir, rootDir, project } = await fixture({ include: ["**/*.ts"] });
    await writeFile(join(dir, "main.ts"), "");
    expect(() => projectInputs({ project })).toThrow(/Ambiguous/);
    expect([...projectInputs({ project, rootDir }).files.values()]).toEqual([join(rootDir, "main.ts")]);
  });
  test("follow transitive imports, excluding orphaned outputs", async () => {
    const { out, rootDir, project } = await fixture({ files: ["src/main.ts"] });
    for (const name of ["helper", "unused"]) {
      await writeFile(join(rootDir, name + ".ts"), "");
      await writeFile(join(out, name + ".js"), 'export * from "./calc.go";');
    }
    const { imports } = await discover(projectInputs({ project }));
    expect(imports).toMatchObject([{ importer: "helper.js", specifier: "./calc.go" }]);
  });
  test("matches standard TypeScript extensions before custom SWC output extensions", async () => {
    const { out, rootDir, project } = await fixture({ include: ["src/**/*"] });
    await writeFile(join(rootDir, "main.mts"), "");
    await writeFile(join(rootDir, "main.cts"), "");
    await writeFile(join(out, "main.mjs"), "");
    await writeFile(join(out, "main.cjs"), "");

    const { files } = projectInputs({ project });
    expect(files.get(join(out, "main.js"))).toBe(join(rootDir, "main.ts"));
    expect(files.get(join(out, "main.mjs"))).toBe(join(rootDir, "main.mts"));
    expect(files.get(join(out, "main.cjs"))).toBe(join(rootDir, "main.cts"));
  });

  test("only reports excluded ambiguous files reached by an emitted import", async () => {
    const { dir, out, rootDir, project } = await fixture({ files: ["src/main.ts"] });
    await writeFile(join(rootDir, "unused.ts"), "");
    await writeFile(join(dir, "unused.ts"), "");
    await writeFile(join(out, "unused.js"), 'import "./missing.go";');

    const inputs = projectInputs({ project });
    expect((await discover(inputs)).imports).toEqual([]);
    await writeFile(join(out, "main.js"), 'import "./unused.js";');
    await expect(discover(inputs)).rejects.toThrow(/Ambiguous sources/);
  });
});
