import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, onTestFinished, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("the esbuild plugin writes runnable Go worker assets directly", async () => {
  const { directory, put } = await goProject();
  await put("style.css", "body { color: red; }");
  await put("bridge.source.txt", 'export { URL } from "alias:go";');
  await put("note.md", "from asset ");
  await put("url.go", 'package fixture\nfunc URL() string { return "ok" }\n');
  await put(
    "entry.ts",
    'import { URL } from "./bridge.source.txt";\nimport { value } from "virtual:hello";\nimport note from "./note.md";\nconsole.log(value + note + await URL());\n',
  );
  const scratch = await mkdtemp(join(await realpath(tmpdir()), "go-mapper-plugin-"));
  onTestFinished(async () => {
    expect(dirname(await realpath(scratch))).toBe(await realpath(tmpdir()));
    await rm(scratch, { recursive: true, force: true });
  });
  const compile = () =>
    build({
      absWorkingDir: directory,
      bundle: true,
      entryPoints: ["entry.ts", "style.css"],
      loader: { ".source.txt": "ts" },
      format: "esm",
      outExtension: { ".js": ".mjs" },
      assetNames: "bin/worker-[hash]",
      outdir: scratch,
      platform: "node",
      plugins: [
        {
          name: "app-resolver",
          setup(plugin) {
            plugin.onLoad({ filter: /\.md$/ }, async ({ path }) => ({
              contents: await readFile(path),
              loader: "text",
            }));
            plugin.onResolve({ filter: /^alias:go$/ }, () => ({ path: join(directory, "url.go") }));
            plugin.onResolve({ filter: /^virtual:hello$/ }, () => ({ path: "hello", namespace: "virtual" }));
            plugin.onLoad({ filter: /.*/, namespace: "virtual" }, () => ({
              contents: 'export const value="hello ";',
            }));
          },
        },
        goModulePlugin(),
      ],
    });
  await compile();
  expect(await readFile(join(scratch, "style.css"), "utf8")).toContain("color: red");
  const bin = join(scratch, "bin");
  const files = await readdir(bin);
  expect(files).toContain("mapper.node");
  expect(files).toHaveLength(2);
  const workers = files.filter((file) => file.startsWith("worker-"));
  expect(workers).toHaveLength(1);
  const mode = (await stat(join(bin, workers[0]))).mode;
  expect(mode & 0o111).toBe(process.platform === "win32" ? 0 : 0o111);
  const result = runNode([join(scratch, "entry.mjs")]);
  expect(result).toMatchObject({ status: 0, stdout: expect.stringMatching(/^hello from asset ok\r?\n$/) });

  const addon = join(bin, "mapper.node");
  await writeFile(addon, "user data");
  await expect(compile()).rejects.toThrow("Native asset already exists");
  expect(await readFile(addon, "utf8")).toBe("user data");
});
