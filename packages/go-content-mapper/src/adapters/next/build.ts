import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stageStandalone } from "./standalone.js";

export async function buildNext(project = "tsconfig.json") {
  const require = createRequire(join(process.cwd(), "package.json"));
  const next = join(dirname(require.resolve("next/package.json")), require("next/package.json").bin.next);
  const tsc = join(dirname(require.resolve("typescript/package.json")), require("typescript/package.json").bin.tsc);
  const scratch = await mkdtemp(join(tmpdir(), "go-mapper-next-"));
  const staging = join(scratch, "standalone.json");
  try {
    function run(command: string[], env = process.env) {
      const result = spawnSync(process.execPath, command, { env, stdio: "inherit" });
      if (result.error) {
        throw result.error;
      }
      if (result.status !== 0) {
        throw new Error(`Next.js build command failed: ${command.join(" ")}`);
      }
    }
    run([next, "typegen"]);
    run([tsc, "--project", project, "--noEmit", "--runExternalCode"]);
    run([next, "build"], {
      ...process.env,
      GO_MAPPER_NEXT_CHECKED_PROJECT: resolve(project),
      GO_MAPPER_NEXT_STAGING: staging,
    });
    const output = await readFile(staging, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") {
        throw error;
      }
    });
    if (output) {
      await stageStandalone(JSON.parse(output));
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
