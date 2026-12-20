import { stat } from "node:fs/promises";
import { join } from "node:path";
import { context, type BuildResult } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, onTestFinished, test } from "vitest";
import { goProject, waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("esbuild watch rebuilds for newly embedded files in a Go workspace", async () => {
  const { directory, put } = await goProject();
  await put(
    "assets.go",
    `package fixture
import "embed"
//go:embed data/*.txt
var embedded embed.FS
func Count() (int32, error) {
  items, err := embedded.ReadDir("data")
  return int32(len(items)), err
}
`,
  );
  await put("data/first.txt", "first");
  await put("entry.ts", 'import { Count } from "./assets.go";\nconsole.log(await Count());\n');
  await put("go.work", "go 1.26.0\nuse ../..\n");
  const revision = await watch(directory, false);
  const workerPath = async (index: number) => {
    const build = await revision(index);
    expect(build.errors).toEqual([]);
    const worker = build.outputFiles?.find((file) => /[/\\]worker-/.test(file.path));
    expect(worker).toBeDefined();
    const addon = build.outputFiles?.find((file) => file.path === join(directory, "bundle", "mapper.node"));
    expect(addon?.contents.byteLength).toBeGreaterThan(0);
    expect(build.metafile?.outputs["bundle/mapper.node"]?.bytes).toBe(addon?.contents.byteLength);
    await expect(stat(join(directory, "bundle"))).rejects.toMatchObject({ code: "ENOENT" });
    return worker?.path;
  };

  const firstWorker = await workerPath(0);
  await put("data/second.txt", "second");
  expect(await workerPath(1)).not.toBe(firstWorker);
});

test("esbuild watch recovers when only the broken Go dependency is saved again", async () => {
  const { directory, put, importPath } = await goProject();
  const save = (label: string) => put("dep/value.go", `package dep\nconst Label = "${label}"\n`);
  await put("dep/value.go", "");
  await put("a/api.go", `package a\nimport "${importPath}/dep"\nfunc Value() string { return dep.Label }\n`);
  await put("entry.ts", 'import { Value } from "./a/api.go";\nconsole.log(await Value());\n');

  const revision = await watch(directory, true);
  const check = async (index: number, label: string) => {
    expect((await revision(index)).errors).toEqual([]);
    const result = runNode([join(directory, "bundle", "entry.js")]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(label);
  };
  expect((await revision(0)).errors[0]?.text).toContain(importPath + "/dep");
  await save("one");
  await check(1, "one");
  await put("dep/value.go", "");
  expect((await revision(2)).errors[0]?.text).toContain(importPath + "/dep");
  await save("two");
  await check(3, "two");
  await save("three");
  await check(4, "three");
});

async function watch(directory: string, write: boolean) {
  const revisions: BuildResult[] = [];
  const watcher = await context({
    absWorkingDir: directory,
    bundle: true,
    entryPoints: ["entry.ts"],
    format: "esm",
    outdir: "bundle",
    platform: "node",
    write,
    logLevel: "silent",
    plugins: [
      goModulePlugin(),
      {
        name: "record-builds",
        setup(plugin) {
          plugin.onEnd((result) => {
            revisions.push(result);
          });
        },
      },
    ],
  });

  onTestFinished(() => watcher.dispose());
  await watcher.watch();
  return async (index: number) => {
    await waitUntil(() => revisions.length > index, "esbuild revision " + (index + 1));
    return revisions[index];
  };
}
