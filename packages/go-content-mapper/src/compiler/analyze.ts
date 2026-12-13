import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import type { AnalyzedModule, MappedModule, RuntimeMetadata, SourceDependencies } from "../contract.js";
import { analyzer, goEnvironment } from "./workspace.js";
import { packageStamp } from "./sources.js";

interface AnalysisOptions {
  content?: string;
  runtime?: boolean;
}

export function analyze(file: string, options: AnalysisOptions & { runtime: true }): AnalyzedModule;
export function analyze(file: string, options?: AnalysisOptions & { runtime?: false }): MappedModule;
export function analyze(file: string, options: AnalysisOptions): MappedModule | AnalyzedModule;
export function analyze(file: string, options: AnalysisOptions = {}): MappedModule | AnalyzedModule {
  return invokeAnalyzer(realpathSync(file), options) as MappedModule | AnalyzedModule;
}

function invokeAnalyzer(file: string, options: AnalysisOptions & { dependenciesOnly?: boolean }) {
  const maxBuffer = 8 * 1024 * 1024;
  let output: string;

  try {
    output = execFileSync(analyzer(), [], {
      cwd: dirname(file),
      env: goEnvironment(),
      maxBuffer,
      encoding: "utf8",
      input: JSON.stringify({ file, ...options }),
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

export function analyzeRevision(path: string, previous?: SourceDependencies) {
  const file = realpathSync(path);
  let dependencies = previous ?? (invokeAnalyzer(file, { dependenciesOnly: true }) as SourceDependencies);

  // Recheck the dependency graph returned with the declarations. Both the graph
  // and the inputs can change while Go is inspecting the package.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = packageStamp(file, dependencies);
    const module = invokeAnalyzer(file, { runtime: true }) as AnalyzedModule;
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
