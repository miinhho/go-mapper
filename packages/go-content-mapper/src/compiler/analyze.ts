import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AnalyzedModule,
  BundleModule,
  MappedModule,
  RuntimeMetadata,
  SourceDependencies,
} from "../contract.js";
import { analyzer, staleRevisionExitCode, goEnvironment } from "./workspace.js";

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

function invokeAnalyzer(file: string, options: AnalysisOptions & { watch?: boolean; watchPaths?: boolean }) {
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

export function analyzeRevision(path: string) {
  const file = realpathSync(path);
  const module = invokeAnalyzer(file, { runtime: true }) as AnalyzedModule;
  return { file, module, stamp: module.stamp };
}

export type WatchPaths = Pick<BundleModule, "watchFiles" | "watchDirs">;
export type BundleFailure = WatchPaths & FailedAnalysis;

export function analyzeBundle(path: string, onFailure?: (failure: BundleFailure) => void) {
  const revision = readBundle(path, !!onFailure);
  if ("diagnostic" in revision) {
    onFailure?.(revision);
    throw new Error(revision.diagnostic);
  }
  return revision;
}

export function analyzeBundleForWatch(path: string) {
  return readBundle(path, true);
}

function readBundle(path: string, watch: boolean): BundleRevision | BundleFailure {
  const file = realpathSync(path);
  const module = invokeAnalyzer(file, { runtime: true, watchPaths: true, watch }) as
    | BundleModule
    | Omit<FailedAnalysis, "file">;
  if ("diagnostic" in module) {
    // A failed first build has no previous watch list. Dependency discovery
    // itself can fail, in which case only the imported package is known.
    const { dependencies } = module;
    return {
      file,
      ...module,
      watchFiles: [...new Set([file, ...(dependencies?.files ?? [])])],
      watchDirs: [
        ...new Set([
          dirname(file),
          ...(dependencies?.directories ?? []),
          ...(dependencies?.embedDirectories ?? []),
        ]),
      ],
    };
  }
  return { file, module, stamp: module.stamp };
}

export type BundleRevision = { file: string; module: BundleModule; stamp: string };
export type AnalyzedRevision = ReturnType<typeof analyzeRevision>;
export type RuntimeRevision = Omit<AnalyzedRevision, "module"> & { module: RuntimeMetadata };

export interface WatchInput {
  file: string;
  stamp: string;
  dependencies?: SourceDependencies;
}

export interface FailedAnalysis extends WatchInput {
  diagnostic: string;
}

export function analyzeForWatch(file: string): AnalyzedRevision | FailedAnalysis {
  const result = invokeAnalyzer(file, { runtime: true, watch: true }) as
    | AnalyzedModule
    | Omit<FailedAnalysis, "file">;
  if ("diagnostic" in result) {
    return { file, ...result };
  }
  return { file, module: result, stamp: result.stamp };
}

// Bundlers can load siblings long after scanning imports, including files
// that export only constants and never trigger worker compilation.
export function checkRevision({ file, module, stamp }: RuntimeRevision) {
  try {
    execFileSync(analyzer(), ["--check"], {
      cwd: dirname(file),
      env: goEnvironment(),
      input: JSON.stringify({ file, dependencies: module.dependencies, stamp }),
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === staleRevisionExitCode) {
      throw new Error("Go sources changed between imports of " + file, { cause: error });
    }
    throw error;
  }
}
