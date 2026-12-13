import { compare, summarize } from "./report.ts";
import { command, parseGo, options, goCount, goDurationMs, makeReport, save } from "./runner.ts";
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
    Object.assign(report.samples, await integration(options));
  }

  console.table(summarize(report));
  save(report);
}
const [suite = "all", base, current] = process.argv.slice(2);
if (suite === "compare") {
  compare(base, current);
} else {
  await run(suite);
}
