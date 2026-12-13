import { execFileSync } from "node:child_process";
import { workerBuildFlags } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { nativeDirectory, workerEnvironment } from "../packages/go-content-mapper/dist/platform/platform.js";
import { resolve } from "node:path";
import { compare, summarize } from "./report.ts";
import {
  command,
  parseGo,
  options,
  stageOptions,
  goCount,
  goDurationMs,
  makeReport,
  save,
  workspace,
} from "./runner.ts";

async function run(suite: string) {
  if (!["ipc", "ipc-trace", "go", "ts", "integration", "scheduling", "groups", "all"].includes(suite)) {
    throw new Error("Unknown suite " + suite);
  }
  const report = makeReport(suite);
  if (suite === "ipc" || suite === "ipc-trace") {
    const { ipc } = await import("./ipc.ts");
    Object.assign(report.options, stageOptions);
    Object.assign(report.samples, await ipc(suite === "ipc-trace", stageOptions));
  }
  if (suite === "go" || suite === "all") {
    const output = command(
      "go",
      "test",
      "./bench/go",
      "-run=^$",
      "-bench=.",
      "-benchmem",
      "-count=" + goCount,
      "-benchtime=" + goDurationMs + "ms",
    );
    Object.assign(report.samples, parseGo(output, goCount));
  }
  if (suite === "scheduling" || suite === "all") {
    const native = nativeDirectory();
    const output = execFileSync(
      "go",
      [
        "test",
        "-tags=ipcbench",
        "./bench/go",
        "-run=^$",
        "-bench=Scheduling",
        "-benchmem",
        "-count=" + goCount,
        "-benchtime=" + goDurationMs + "ms",
      ],
      {
        cwd: workspace,
        encoding: "utf8",
        env: { ...workerEnvironment(native), ...workerBuildFlags(native) },
      },
    );
    Object.assign(report.samples, parseGo(output, goCount));
  }
  if (suite === "ts" || suite === "all") {
    const { typescript } = await import("./typescript.ts");
    Object.assign(report.samples, typescript(options));
  }
  if (suite === "integration" || suite === "all") {
    const { integration } = await import("./integration.ts");
    report.options.stageRounds = stageOptions.rounds;
    report.options.stageWarmup = stageOptions.warmup;
    Object.assign(report.samples, await integration(options, stageOptions));
  }
  if (suite === "groups" || suite === "all") {
    const { groups } = await import("./groups.ts");
    Object.assign(report.samples, await groups(options));
  }

  console.table(summarize(report));
  save(report);
}
const [suite = "all", base, current] = process.argv.slice(2);
if (suite === "compare") {
  if (!base || !current) {
    throw new Error("Supply both <before.json> and <after.json> for comparison");
  }
  compare(resolve(workspace, base), resolve(workspace, current));
} else {
  await run(suite);
}
