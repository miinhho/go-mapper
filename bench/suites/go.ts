import { execFileSync } from "node:child_process";
import { workerBuildFlags } from "../../packages/go-content-mapper/dist/compiler/worker-build.js";
import {
  nativeDirectory,
  workerEnvironment,
} from "../../packages/go-content-mapper/dist/platform/platform.js";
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
    const native = nativeDirectory();
    args.push("-tags=ipcbench", "-bench=Scheduling");
    env = { ...workerEnvironment(native), ...workerBuildFlags(native) };
  } else {
    args.push("-bench=.");
  }

  const output = execFileSync("go", args, { cwd: workspace, env, encoding: "utf8", windowsHide: true });
  return parseGo(output, goCount);
}
