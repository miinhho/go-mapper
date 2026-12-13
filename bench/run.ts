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
  if (!["go", "ts", "integration", "all"].includes(suite)) {
    throw new Error("Unknown suite " + suite);
  }
  const report = makeReport(suite);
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
