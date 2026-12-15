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

export interface SourceDependencies {
  directories: string[];
  embedDirectories: string[];
  files: string[];
}

export interface RuntimeMetadata extends WorkerModule {
  constantDigest?: string;
  package: string;
  worker: string;
  workspace: string;
  dependencies: SourceDependencies;
  signatures: (Signature & { file: string })[];
}

export interface AnalyzedModule extends ModuleExports, RuntimeMetadata {}
