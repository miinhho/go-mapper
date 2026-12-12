import type { Signature } from "./types/signature.js";
export interface ModuleExports {
  names: string[];
  unsupported?: { name: string; reason: string }[];
}

export interface MappedModule extends ModuleExports {
  text: string;
  mappings: [number, number, number, number, number, number][];
}

export interface WorkerModule {
  schema: string;
  signatures: Signature[];
}

export interface SourceDependencies {
  directories: string[];
  embedDirectories: string[];
  files: string[];
}

export interface RuntimeMetadata extends WorkerModule {
  package: string;
  worker: string;
  workspace: string;
  dependencies: SourceDependencies;
  schemaNs?: number;
  signatures: (Signature & { file: string })[];
}

export interface AnalyzedModule extends ModuleExports, RuntimeMetadata {}
