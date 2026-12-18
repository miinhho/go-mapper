import { digest } from "../digest.js";
import { executable } from "../compiler/workspace.js";

export function workerFile(contents: Uint8Array) {
  return "worker-" + digest(contents) + executable;
}

export function isWorkerFile(name: string) {
  return /^worker-[a-f0-9]{64}(?:\.exe)?$/.test(name);
}
