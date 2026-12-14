import { execFileSync } from "node:child_process";
import { workerBuildFlags } from "../../packages/go-content-mapper/dist/compiler/worker-build.js";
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
  let env = process.env;

  if (suite === "scheduling") {
    args.push("-tags=ipcbench", "-bench=Scheduling");
    env = { ...process.env, ...workerBuildFlags() };
  } else {
    args.push("-bench=.");
  }

  const output = execFileSync("go", args, { cwd: workspace, env, encoding: "utf8", windowsHide: true });
  return parseGo(output, goCount);
}
