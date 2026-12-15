import { dirname } from "node:path";

// ESM keeps exported literals even when a later call rebuilds the Go package.
// A constants-only sibling has no worker binding of its own.
const digests = new Map<string, string>();

export function checkConstants(file: string, digest: string | undefined) {
  const directory = dirname(file);
  const loaded = digests.get(directory);
  if (loaded !== undefined && loaded !== digest) {
    throw new Error(`Go constants changed in ${directory}. Restart Node to reload the imported values.`);
  }
}

export function pinConstants(file: string, digest: string) {
  checkConstants(file, digest);
  digests.set(dirname(file), digest);
}
