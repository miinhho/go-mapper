import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { compare, summarize, type Report } from "./report.ts";

function command(file: string, ...args: string[]) {
  return execFileSync(file, args, { encoding: "utf8", windowsHide: true }).trim();
}

function goBenchmarks() {
  const output = command(
    "go",
    "test",
    "./bench/go",
    "-run=^$",
    "-bench=.",
    "-benchmem",
    "-count=5",
    "-benchtime=100ms",
  );
  const samples: Report["samples"] = {};
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("Benchmark")) {
      continue;
    }
    const [name, , ...metrics] = line.trim().split(/\s+/);
    for (let i = 0; i < metrics.length; i += 2) {
      const metric = "go." + name.replace(/-\d+$/, "") + "." + metrics[i + 1];
      (samples[metric] ??= []).push(Number(metrics[i]));
    }
  }
  if (!Object.keys(samples).length || Object.values(samples).some((values) => values.length !== 5)) {
    throw new Error("Incomplete Go benchmark output");
  }
  return samples;
}

async function run(suite: string) {
  if (!["go", "ts", "integration", "all"].includes(suite)) {
    throw new Error("Unknown suite " + suite);
  }
  const options = { rounds: 40, warmup: 10 };
  const report: Report = {
    version: 1,
    revision: command("git", "rev-parse", "HEAD") + (command("git", "status", "--porcelain") ? "-dirty" : ""),
    date: new Date().toISOString(),
    environment: {
      node: process.version,
      go: command("go", "version"),
      platform: process.platform,
      arch: process.arch,
      os: release(),
      cpu: cpus()[0].model,
      threads: cpus().length,
    },
    options: { suite, ...options, goCount: 5, goDurationMs: 100 },
    samples: {},
  };
  if (suite === "go" || suite === "all") {
    Object.assign(report.samples, goBenchmarks());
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
  const directory = join(".go-mapper", "bench");
  mkdirSync(directory, { recursive: true });
  const file = join(directory, suite + "-" + report.date.replaceAll(":", "-") + ".json");
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(file);
}

const [suite = "all", base, current] = process.argv.slice(2);
if (suite === "compare") {
  compare(base, current);
} else {
  await run(suite);
}
