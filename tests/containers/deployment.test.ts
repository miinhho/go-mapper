import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildProject } from "../../packages/go-content-mapper/dist/build/project.js";
import { runtime, runInRuntime } from "./runtime.ts";

test("recovers a prebuilt import after worker startup exhausts shared memory", async () => {
  const project = await mkdtemp(join(tmpdir(), "mapper-deployment-"));
  try {
    const config = join(project, "tsconfig.json");
    const dist = join(project, "dist");
    await mkdir(dist);
    await writeFile(config, JSON.stringify({ compilerOptions: { rootDir: ".", outDir: "dist" } }));
    await writeFile(join(project, "go.mod"), "module example.org/deploy\n\ngo 1.26.0\n");
    await writeFile(
      join(project, "math.go"),
      `package math

import (
  "errors"
  "os"
  "syscall"
)

// Fill the container's private mount after Node has opened its client.
func init() {
  if os.Getenv("TEST_FILL_SHM") == "" { return }
  err := os.WriteFile("/dev/shm/pressure", make([]byte, 64<<20), 0600)
  if !errors.Is(err, syscall.ENOSPC) { panic("expected ENOSPC") }
}

func Add(a,b int32) int32 { return a+b }
`,
    );
    await writeFile(
      join(project, "main.ts"),
      `import assert from "node:assert/strict";
import { readdirSync, unlinkSync } from "node:fs";
import { Add } from "./math.go";

process.env.TEST_FILL_SHM = "1";
await assert.rejects(Add(10, 20), { code: "GM_SHM_FULL", stage: "ipc.open" });
delete process.env.TEST_FILL_SHM;
unlinkSync("/dev/shm/pressure");
// iceoryx2 retains one global management file across sessions.
assert.deepEqual(readdirSync("/dev/shm").filter(name => !name.endsWith(".global_mgmt")), []);
console.log(await Add(10, 20));
`,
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
    expect(output.split("\n").at(-1)).toBe("30");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}, 300_000);
