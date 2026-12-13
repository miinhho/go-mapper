import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildProject } from "../../packages/go-content-mapper/dist/build/project.js";
import { runtime, runInRuntime } from "./runtime.ts";

test("runs a prebuilt import with only the published packages and Node", async () => {
  const project = await mkdtemp(join(tmpdir(), "mapper-deployment-"));
  try {
    const config = join(project, "tsconfig.json");
    const dist = join(project, "dist");
    await mkdir(dist);
    await writeFile(config, JSON.stringify({ compilerOptions: { rootDir: ".", outDir: "dist" } }));
    await writeFile(join(project, "go.mod"), "module example.org/deploy\n\ngo 1.26.0\n");
    await writeFile(join(project, "math.go"), "package math\nfunc Add(a,b int32) int32 { return a+b }\n");
    await writeFile(
      join(project, "main.ts"),
      'import { Add } from "./math.go"; console.log(await Add(10, 20));\n',
    );
    await copyFile(join(project, "main.ts"), join(dist, "main.js"));
    await buildProject({ project: config });

    const image = runtime(64).withCopyDirectoriesToContainer([{ source: dist, target: "/app/dist" }]);
    const output = await runInRuntime(image, [
      "node",
      "--import",
      "go-content-mapper/prebuilt",
      "dist/main.js",
    ]);
    expect(output).toBe("30");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}, 300_000);
