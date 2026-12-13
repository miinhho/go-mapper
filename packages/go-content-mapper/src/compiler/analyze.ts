import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AnalyzedModule, MappedModule, RuntimeMetadata, SourceDependencies } from "../contract.js";
import { analyzer } from "./workspace.js";
import { packageStamp } from "./sources.js";

interface AnalysisOptions {
  content?: string;
  runtime?: boolean;
}

export function analyze(file: string, options: AnalysisOptions & { runtime: true }): AnalyzedModule;
export function analyze(file: string, options?: AnalysisOptions): MappedModule;
export function analyze(file: string, options: AnalysisOptions = {}): MappedModule | AnalyzedModule {
  return invokeAnalyzer(file, options) as MappedModule | AnalyzedModule;
}

function invokeAnalyzer(file: string, options: AnalysisOptions & { dependenciesOnly?: boolean }) {
  const original = realpathSync(resolve(file));
  const maxBuffer = 8 * 1024 * 1024;
  let output: string;

  try {
    output = execFileSync(analyzer(), [], {
      cwd: dirname(original),
      maxBuffer,
      encoding: "utf8",
      input: JSON.stringify({ file: original, ...options }),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOBUFS") {
      throw new Error("Go analyzer output exceeds 8 MiB. Reduce exported types or split the package.", {
        cause: error,
      });
    }

    throw error;
  }

  return JSON.parse(output) as unknown;
}

export function analyzeRevision(file: string, previous?: SourceDependencies) {
  let dependencies = previous ?? (invokeAnalyzer(file, { dependenciesOnly: true }) as SourceDependencies);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = packageStamp(file, dependencies);
    const module = analyze(file, { runtime: true });
    const stamp = packageStamp(file, module.dependencies);
    if (before === stamp) {
      return { file, module, stamp };
    }
    dependencies = module.dependencies;
  }

  throw new Error("Go sources changed while analyzing " + file);
}

export type AnalyzedRevision = ReturnType<typeof analyzeRevision>;
export type RuntimeRevision = Omit<AnalyzedRevision, "module"> & { module: RuntimeMetadata };
