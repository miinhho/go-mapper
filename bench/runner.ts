import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { summarize, type Report } from "./report.ts";

export function command(file: string, ...args: string[]) {
  return execFileSync(file, args, { encoding: "utf8", windowsHide: true }).trim();
}

export function parseGo(output: string, count: number): Report["samples"] {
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
  if (!Object.keys(samples).length || Object.values(samples).some((values) => values.length !== count)) {
    throw new Error("Incomplete Go benchmark output");
  }
  return samples;
}

export const options = { rounds: 120, warmup: 20 };
// Rotate the three Node paths through equal positions after the client has warmed up.
export const stageOptions = { rounds: 1200, warmup: 300 };
export const goCount = 6;
export const goDurationMs = 250;
export function makeReport(suite: string): Report {
  return {
    version: 3,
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
    options: { suite, ...options, goCount, goDurationMs },
    samples: {},
  };
}

export function save(report: Report) {
  summarize(report);
  const directory = join(".go-mapper", "bench");
  mkdirSync(directory, { recursive: true });
  const file = join(
    directory,
    report.options.suite +
      "-" +
      report.revision.slice(0, 12) +
      "-" +
      report.date.replaceAll(":", "-") +
      ".json",
  );
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(file);
}
