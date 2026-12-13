import { resolve } from "node:path";
import { compare, summarize } from "./core/report.ts";
import { makeReport, save, workspace } from "./core/runner.ts";
import { selectSuites } from "./suites/index.ts";

const [suite = "all", base, current] = process.argv.slice(2);

if (suite === "compare") {
  if (!base || !current) {
    throw new Error("Supply both <before.json> and <after.json> for comparison");
  }
  compare(resolve(workspace, base), resolve(workspace, current));
} else {
  const selected = selectSuites(suite);
  const report = makeReport(suite);
  for (const workload of selected) {
    Object.assign(report.options, workload.options);
    Object.assign(report.samples, await workload.run());
  }
  console.table(summarize(report));
  save(report);
}
