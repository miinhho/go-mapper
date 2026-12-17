import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeDirectory } from "../../packages/go-content-mapper/dist/compiler/workspace.js";
import { parseGo } from "../core/go-output.ts";
import { goCount, goDurationMs, workspace } from "../core/runner.ts";

export function runGo(suite: "go" | "scheduling") {
  const args = [
    "test",
    "./bench/go",
    "-run=^$",
    "-benchmem",
    "-count=" + goCount,
    "-benchtime=" + goDurationMs + "ms",
  ];

  function run(env: NodeJS.ProcessEnv) {
    const output = execFileSync("go", args, { cwd: workspace, env, encoding: "utf8", windowsHide: true });
    return parseGo(output, goCount);
  }

  if (suite === "go") {
    args.push("-bench=.");
    return run(process.env);
  }

  // Only the staged runtime has the native library and generated cgo directives.
  args.push("-tags=ipcbench", "-bench=Scheduling");
  const directory = mkdtempSync(join(tmpdir(), "go-mapper-scheduling-"));
  try {
    execFileSync("go", ["work", "init", workspace, runtimeDirectory()], {
      cwd: directory,
      windowsHide: true,
    });
    return run({ ...process.env, CGO_ENABLED: "1", GOWORK: join(directory, "go.work") });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
