import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { nativeDirectory } from "../platform/platform.js";
import type { RuntimeRevision } from "./analyze.js";
import { packageStamp } from "./sources.js";
import { analyzer, tools, executable, goEnvironment } from "./workspace.js";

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
    "internal/ipc",
    "internal/contract",
    "internal/binding",
    "internal/codec",
    "internal/protobuf",
    "internal/protocol",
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

interface Program {
  prefix: string;
  workspace: string;
  worker: string;
}

function program(packages: readonly RuntimeRevision[]): Program {
  const [first] = packages;
  if (!first) {
    throw new Error("Cannot build an empty Go worker");
  }
  if (packages.length === 1 && !first.module.constantDigest) {
    const { package: prefix, workspace, worker } = first.module;
    return { prefix, workspace, worker };
  }

  const inputs = packages.map(({ file, module }) => ({
    file,
    package: module.package,
    schema: module.schema,
    constantDigest: module.constantDigest,
    signatures: module.signatures,
  }));
  const output = execFileSync(analyzer(), ["--worker-group"], {
    input: JSON.stringify({ entries: inputs, tools }),
    cwd: dirname(first.file),
    env: goEnvironment(),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: packages.length * 8 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(output) as Program;
}

function checkInputs(packages: readonly RuntimeRevision[]) {
  for (const { file, module, stamp } of packages) {
    if (packageStamp(file, module.dependencies) !== stamp) {
      throw new Error("Go sources changed while building " + file);
    }
  }
}

export function buildWorker(revision: RuntimeRevision, options?: { trimpath?: boolean }) {
  return buildGroup([revision], options);
}

export async function buildGroup(
  packages: readonly RuntimeRevision[],
  { trimpath = false } = {},
): Promise<WorkerArtifact> {
  // Go compares the physical working directory to the module paths in go.work.
  const directory = await mkdtemp(join(await realpath(tmpdir()), "go-mapper-worker-"));
  const source = join(directory, "main.go");
  const binary = join(directory, "worker" + executable);
  const remove = () => rm(directory, { recursive: true, force: true, maxRetries: 3 });

  try {
    const module = program(packages);
    await prepareModule(directory, module.prefix);
    await writeFile(join(directory, "go.work"), module.workspace);
    await writeFile(source, module.worker);

    const flags = trimpath ? ["-trimpath"] : [];

    // Preparation yielded to the caller. Verify its current build selection
    // before capturing the child's environment, even if flags change back later.
    checkInputs(packages);
    const started = performance.now();
    await run("go", ["build", ...flags, "-o", binary, "."], {
      cwd: directory,
      env: { ...goEnvironment(), ...workerBuildFlags(), GOWORK: join(directory, "go.work") },
      windowsHide: true,
    });

    // Go compiles the live package, while the generated wrapper embeds the analyzed schema.
    checkInputs(packages);

    return { binary, remove, buildMs: performance.now() - started, binaryBytes: (await stat(binary)).size };
  } catch (error) {
    await remove();
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    throw new Error(stderr.trim() || String(error), { cause: error });
  }
}

function cppRuntimeFlags(archive: (name: string) => string) {
  switch (process.platform) {
    case "linux":
      return [archive("c++"), archive("c++abi")];
    case "darwin":
      return ["-lc++"];
    default:
      return [];
  }
}

export function workerBuildFlags() {
  const native = nativeDirectory();
  const archive = (name: string) => JSON.stringify(join(native, "lib" + name + ".a"));
  const system = readFileSync(join(native, "gomapper_ipc_linkopts.txt"), "utf8").trim().split(/\s+/);
  return {
    CGO_CPPFLAGS: [process.env.CGO_CPPFLAGS, JSON.stringify("-I" + join(native, "include"))]
      .filter(Boolean)
      .join(" "),
    CGO_LDFLAGS: [
      process.env.CGO_LDFLAGS,
      archive("gomapper_ipc"),
      archive("gomapper_iox"),
      ...cppRuntimeFlags(archive),
      ...system,
    ]
      .filter(Boolean)
      .join(" "),
  };
}
