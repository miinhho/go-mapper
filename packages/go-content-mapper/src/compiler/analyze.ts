import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { AnalyzedModule, MappedModule, Transport } from "../contract.js";
import { analyzer, root } from "./workspace.js";

interface AnalysisOptions {
  content?: string;
  runtime?: boolean;
  transport?: Transport;
}

export function analyze(file: string, options: AnalysisOptions & { runtime: true }): AnalyzedModule;
export function analyze(file: string, options?: AnalysisOptions): MappedModule;
export function analyze(file: string, options: AnalysisOptions = {}): MappedModule | AnalyzedModule {
  const original = realpathSync(resolve(file));
  const output = execFileSync(analyzer, [], {
    cwd: root,
    encoding: "utf8",
    input: JSON.stringify({ file: original, ...options }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  if (options.runtime) {
    const module = JSON.parse(output) as AnalyzedModule;
    module.signatures ??= [];
    return module;
  }
  return JSON.parse(output) as MappedModule;
}
