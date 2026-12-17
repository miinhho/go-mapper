import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { concurrency, timeoutDefaults } from "../settings.js";

function manifestAt(start: string) {
  let directory = resolve(start);
  for (;;) {
    const path = join(directory, "package.json");
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) {
      return path;
    }
    const parent = dirname(directory);
    if (parent === directory || basename(directory) === "node_modules") {
      return undefined;
    }
    directory = parent;
  }
}

export function projectSettings(start: string) {
  const manifest = manifestAt(start);
  const isolate = new Set<string>();
  if (!manifest) {
    return { manifest, isolate, worker: timeoutDefaults(undefined) };
  }

  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  const config = pkg["go-content-mapper"] === undefined ? {} : pkg["go-content-mapper"];
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("go-content-mapper in " + manifest + " must be an object");
  }

  if (config.isolate !== undefined) {
    if (!Array.isArray(config.isolate)) {
      throw new Error("go-content-mapper.isolate must be an array of Go package directories");
    }
    for (const entry of config.isolate) {
      if (typeof entry !== "string" || !entry.trim() || isAbsolute(entry)) {
        throw new Error("go-content-mapper.isolate expects package.json-relative directories");
      }
      const path = resolve(dirname(manifest), entry);
      if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error("Missing go-content-mapper.isolate directory: " + path);
      }
      isolate.add(realpathSync(path));
    }
  }
  const worker = timeoutDefaults(config.timeout);
  if (config.concurrency !== undefined) {
    worker.concurrency = concurrency(config.concurrency);
  }
  return { manifest, isolate, worker };
}
