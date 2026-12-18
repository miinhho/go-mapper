import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { projectSettings } from "../../project/settings.js";
import type { WorkerDefaults } from "../../settings.js";

export interface LoaderOptions {
  imports: string;
  prefix: string;
  manifest: string;
  worker: WorkerDefaults;
}

export interface BuildRequest {
  project: string;
  isolate: string[];
  loader: LoaderOptions;
}

export interface BuildOutput {
  projectDir: string;
  distDir: string;
  standaloneRoot?: string;
  manifest: string | null;
}

// The CLI and Next's config can run in different processes. Each invocation owns
// one directory, including loader registrations, until the Next process exits.
export function sessionFiles(directory: string) {
  return {
    project: join(directory, "project"),
    request: join(directory, "request.json"),
    dist: join(directory, "dist"),
    result: join(directory, "result.json"),
  };
}

export async function prepareBuild(directory: string, project: string) {
  const { worker, isolate } = projectSettings(process.cwd());
  const id = randomUUID();
  const loader = {
    imports: directory,
    worker,
    manifest: `bindings-${id}.json`,
    prefix: id.replaceAll("-", ""),
  };
  const request: BuildRequest = { project, isolate: [...isolate], loader };
  await writeFile(sessionFiles(directory).request, JSON.stringify(request));
  return loader.prefix;
}

export async function optionalFile(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}
