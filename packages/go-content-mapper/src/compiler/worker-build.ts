import { execFile } from "node:child_process";
import { mkdtemp, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Transport } from "../contract.js";
import { cache, executable, root } from "./workspace.js";

const run = promisify(execFile);

export interface WorkerArtifact {
  binary: string;
  buildMs: number;
  binaryBytes: number;
  remove(): Promise<void>;
}

export async function buildWorker(worker: string, transport: Transport, { trimpath = false } = {}): Promise<WorkerArtifact> {
  const directory = await mkdtemp(join(cache, "worker-"));
  const source = join(directory, "main.go");
  const binary = join(directory, "worker" + executable);
  const remove = async () => {
    await rm(source, { force: true });
    await rm(binary, { force: true });
    await rmdir(directory);
  };
  try {
    await writeFile(source, worker);
    const flags = transport === "connect" ? ["-tags", "gomapper_connect"] : [];
    if (trimpath) flags.push("-trimpath");
    const started = performance.now();
    await run("go", ["build", ...flags, "-o", binary, source], { cwd: root, windowsHide: true });
    return { binary, remove, buildMs: performance.now() - started, binaryBytes: (await stat(binary)).size };
  } catch (error) {
    await remove();
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    throw new Error(stderr.trim() || String(error), { cause: error });
  }
}
