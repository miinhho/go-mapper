import { stat } from "node:fs/promises";
import { join } from "node:path";
import { context, type BuildResult } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { goProject, waitUntil } from "../../support/go-project.js";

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
  const revisions: BuildResult[] = [];
  const watcher = await context({
    absWorkingDir: directory,
    bundle: true,
    entryPoints: ["entry.ts"],
    format: "esm",
    outdir: "bundle",
    platform: "node",
    write: false,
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

  const revision = async (index: number) => {
    await waitUntil(() => revisions.length > index, "esbuild revision " + (index + 1));
    const build = revisions[index];
    expect(build.errors).toEqual([]);
    const worker = build.outputFiles?.find((file) => /[/\\]worker-/.test(file.path));
    expect(worker).toBeDefined();
    const addon = build.outputFiles?.find((file) => file.path === join(directory, "bundle", "mapper.node"));
    expect(addon?.contents.byteLength).toBeGreaterThan(0);
    expect(build.metafile?.outputs["bundle/mapper.node"]?.bytes).toBe(addon?.contents.byteLength);
    await expect(stat(join(directory, "bundle"))).rejects.toMatchObject({ code: "ENOENT" });
    return worker?.path;
  };

  try {
    await watcher.watch();
    const firstWorker = await revision(0);
    await put("data/second.txt", "second");
    const secondWorker = await revision(1);
    expect(secondWorker).not.toBe(firstWorker);
  } finally {
    await watcher.dispose();
  }
});
