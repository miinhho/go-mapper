import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, onTestFinished, expect } from "vitest";
import { projectInputs } from "../../packages/go-content-mapper/dist/build/inputs.js";
import { discover } from "../../packages/go-content-mapper/dist/build/imports.js";
import { publishProject } from "../../packages/go-content-mapper/dist/build/output.js";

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
test("reject legacy builds without deleting artifacts", async () => {
  const { out, project } = await fixture({});
  await writeFile(join(out, "main.js"), 'import "./.go/' + "a".repeat(64) + '.mjs";');
  await expect(discover(projectInputs({ project }))).rejects.toThrow(/Legacy Go/);
  await mkdir(join(out, ".go"));
  const manifest = join(out, ".go/manifest.json");
  const legacy = JSON.stringify({ format: "go-content-mapper/1" });
  await writeFile(manifest, legacy);
  await expect(publishProject(out, new Map())).rejects.toThrow(/Legacy Go/);
  expect(await readFile(manifest, "utf8")).toBe(legacy);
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
