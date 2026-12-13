import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Report } from "./report.ts";

export const callsFixture = fileURLToPath(new URL("../fixture/calls.go", import.meta.url));

// bazel run starts in the runfiles tree. Git metadata and stored reports
// belong to the developer's checkout.
export const workspace = process.env.BUILD_WORKSPACE_DIRECTORY ?? process.cwd();

export function command(file: string, ...args: string[]) {
  return execFileSync(file, args, { cwd: workspace, encoding: "utf8", windowsHide: true }).trim();
}

export interface Sampling {
  rounds: number;
  warmup: number;
}

export const options: Sampling = { rounds: 120, warmup: 20 };
// Rotate the two Node paths through equal positions after the client has warmed up.
export const stageOptions: Sampling = { rounds: 1200, warmup: 300 };
export const goCount = 6;
export const goDurationMs = 250;

export function makeReport(suite: string): Report {
  const processors = cpus();
  return {
    version: 4,
    revision: command("git", "rev-parse", "HEAD") + (command("git", "status", "--porcelain") ? "-dirty" : ""),
    date: new Date().toISOString(),
    environment: {
      bazelMode: process.env.GO_MAPPER_BAZEL_MODE ?? "unknown",
      node: process.version,
      go: command("go", "version"),
      platform: process.platform,
      arch: process.arch,
      os: release(),
      cpu: processors[0].model,
      threads: processors.length,
    },
    options: { suite, ...options, goCount, goDurationMs },
    samples: {},
  };
}

export function save(report: Report) {
  const directory = join(workspace, ".go-mapper", "bench");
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
