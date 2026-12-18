import type { RuntimeRules, Signature } from "./types/signature.js";

export interface ModuleExports {
  names: string[];
  constants?: { name: string; literal: string }[];
  unsupported?: { name: string; reason: string }[];
}

export interface MappedModule extends ModuleExports {
  text: string;
  mappings: [number, number, number, number, number, number][];
}

export interface WorkerModule {
  rules: RuntimeRules;
  schema: string;
  signatures: Signature[];
}

// Generated modules and worker binaries must use the same wire format as the runtime.
export const workerProtocol = 3;
export interface PrebuiltModule extends WorkerModule {
  protocol: typeof workerProtocol;
}

export interface SourceDependencies {
  directories: string[];
  embedDirectories: string[];
  embedPatterns?: Record<string, string[]>;
  files: string[];
}

export interface RuntimeMetadata extends WorkerModule {
  constantDigest?: string;
  package: string;
  dependencies: SourceDependencies;
  signatures: (Signature & { file: string })[];
}

export interface AnalyzedModule extends ModuleExports, RuntimeMetadata {
  stamp: string;
}

export interface BundleModule extends AnalyzedModule {
  watchFiles: string[];
  watchDirs: string[];
}
