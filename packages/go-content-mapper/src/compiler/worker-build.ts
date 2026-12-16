import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { RuntimeRevision } from "./analyze.js";
import { analyzer, staleRevisionExitCode, executable, goEnvironment, runtimeDirectory } from "./workspace.js";

const run = promisify(execFile);

export interface WorkerArtifact {
  binary: string;
  buildMs: number;
  binaryBytes: number;
  remove(): Promise<void>;
}

export class StaleRevisionError extends Error {}

export function buildWorker(revision: RuntimeRevision, options?: { trimpath?: boolean }) {
  return buildGroup([revision], options);
}

export async function buildGroup(
  packages: readonly RuntimeRevision[],
  { trimpath = false } = {},
): Promise<WorkerArtifact> {
  if (!packages.length) {
    throw new Error("Cannot build an empty Go worker");
  }

  const entries = packages.map(({ file, stamp, module }) => ({
    file,
    package: module.package,
    schema: module.schema,
    constantDigest: module.constantDigest,
    signatures: module.signatures,
    dependencies: module.dependencies,
    stamp,
  }));
  const runtimeDir = runtimeDirectory();
  const directory = await mkdtemp(join(await realpath(tmpdir()), "go-mapper-worker-"));
  const binary = join(directory, "worker" + executable);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 3 });

  try {
    const input = JSON.stringify({ entries, runtimeDir, output: binary, trimpath });
    const started = performance.now();
    const build = run(analyzer(), ["--build"], {
      cwd: dirname(entries[0].file),
      env: goEnvironment(),
      windowsHide: true,
    });
    // If the analyzer exits before reading the request, surface its diagnostic.
    build.child.stdin?.on("error", () => {}).end(input);
    await build;

    return { binary, remove, buildMs: performance.now() - started, binaryBytes: (await stat(binary)).size };
  } catch (error) {
    await remove();
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    if (error instanceof Error && "code" in error && error.code === staleRevisionExitCode) {
      throw new StaleRevisionError(stderr, { cause: error });
    }
    throw new Error(stderr || String(error), { cause: error });
  }
}
