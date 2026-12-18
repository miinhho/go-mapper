import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PrebuiltModule } from "../../contract.js";
import { bindBundled } from "../../runtime/prebuilt.js";
import type { WorkerDefaults } from "../../settings.js";

export type WorkerManifest = Record<string, { file: string; offset: number }>;

const manifests = new Map<string, WorkerManifest>();

export function bindFromManifest(
  path: string,
  key: string,
  module: PrebuiltModule,
  defaults: WorkerDefaults,
  markerUrl: string,
) {
  // The emitted asset marks a live binding during compilation. Only its URL is used here.
  if (typeof markerUrl !== "string" || !markerUrl) {
    throw new Error("Missing Go worker marker for binding " + key);
  }
  const file = resolve(process.cwd(), path);
  let manifest = manifests.get(file);
  if (!manifest) {
    const parsed: WorkerManifest = JSON.parse(readFileSync(file, "utf8"));
    manifests.set(file, parsed);
    manifest = parsed;
  }
  const entry = manifest[key];
  if (!entry) {
    throw new Error("Missing Go worker binding " + key + " in " + path);
  }
  const directory = dirname(file);
  return bindBundled(pathToFileURL(join(directory, entry.file)), module, entry.offset, defaults);
}
