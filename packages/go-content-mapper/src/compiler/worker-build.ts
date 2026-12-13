import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { RuntimeRevision } from "./analyze.js";
import { packageStamp } from "./sources.js";
import { tools, executable } from "./workspace.js";

const run = promisify(execFile);

// A child module can import the consumer's internal packages. Keep the contract
// private to that module and isolate all Go writes in the build directory.
async function prepareModule(directory: string, target: string) {
  const prefix = target + "/gomapperworker";
  const copy = async (name: string) => {
    const source = await readFile(join(tools, name), "utf8");
    await writeFile(
      join(directory, name),
      source.replaceAll("github.com/miinhho/go-mapper", () => prefix),
    );
  };

  await copy("go.mod");
  await copyFile(join(tools, "go.sum"), join(directory, "go.sum"));

  for (const sub of [
    "internal/worker",
    "internal/contract",
    "internal/binding",
    "internal/codec",
    "internal/protobuf",
  ]) {
    await mkdir(join(directory, sub), { recursive: true });
    for (const name of await readdir(join(tools, sub))) {
      if (name.endsWith(".go")) {
        await copy(join(sub, name));
      }
    }
  }
}

export interface WorkerArtifact {
  binary: string;
  buildMs: number;
  binaryBytes: number;
  remove(): Promise<void>;
}

export async function buildWorker(
  { file, module, stamp }: RuntimeRevision,
  { trimpath = false } = {},
): Promise<WorkerArtifact> {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-worker-"));
  const source = join(directory, "main.go");
  const binary = join(directory, "worker" + executable);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 3 });

  try {
    await prepareModule(directory, module.package);
    await writeFile(join(directory, "go.work"), module.workspace);
    await writeFile(source, module.worker);

    const flags = trimpath ? ["-trimpath"] : [];

    const shared = !!process.env.GO_MAPPER_SHM_ADDON;
    if (shared) {
      flags.push("-tags", "gomapper_shm");
    }

    const started = performance.now();
    await run("go", ["build", ...flags, "-o", binary, "."], {
      cwd: directory,
      env: { ...process.env, ...(shared ? { CGO_ENABLED: "1" } : {}), GOWORK: join(directory, "go.work") },
      windowsHide: true,
    });

    // Go compiles the live package, while the generated wrapper embeds the analyzed schema.
    if (packageStamp(file, module.dependencies) !== stamp) {
      throw new Error("Go sources changed while building " + file);
    }

    return { binary, remove, buildMs: performance.now() - started, binaryBytes: (await stat(binary)).size };
  } catch (error) {
    await remove();
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    throw new Error(stderr.trim() || String(error), { cause: error });
  }
}
