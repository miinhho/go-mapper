import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeDirectory } from "../platform/platform.js";

export interface WorkerAssets {
  binary: string;
  native: string;
}

export function bundledAssets(url: URL): WorkerAssets {
  const binary = fileURLToPath(url);
  return { binary, native: dirname(binary) };
}

export function workerAssets(binary: string, native = nativeDirectory()): WorkerAssets {
  return { binary, native };
}
