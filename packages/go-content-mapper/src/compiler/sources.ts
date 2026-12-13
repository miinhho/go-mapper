import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type { SourceDependencies } from "../contract.js";

export const configFiles = ["go.mod", "go.sum", "go.work", "go.work.sum"];

const goSourceExtensions = new Set([
  ".go",
  ".s",
  ".S",
  ".sx",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".f",
  ".F",
  ".for",
  ".f90",
  ".m",
  ".swig",
  ".swigcxx",
  ".syso",
]);

function sourceFiles(directory: string) {
  try {
    return readdirSync(directory)
      .filter((name) => {
        // Match go/build's production file names. Explicit embed inputs are tracked separately.
        if (name.startsWith(".") || name.startsWith("_") || name.endsWith("_test.go")) {
          return false;
        }

        return goSourceExtensions.has(extname(name));
      })
      .map((name) => join(directory, name));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

function dependencyFiles(file: string, dependencies: SourceDependencies) {
  const files = new Set(dependencies.files);
  // A new go.mod between a local import and its module can move it out of the build.
  // The entry directory and its ancestors already have their own module lookup.
  const entry = dirname(file);
  for (const directory of dependencies.directories) {
    for (let current = directory; current !== entry; current = dirname(current)) {
      const module = join(current, "go.mod");
      if (files.has(module) || dirname(current) === current) {
        break;
      }
      files.add(module);
    }
  }

  return files;
}

function watchFiles(file: string, dependencies: SourceDependencies) {
  const directory = dirname(file);
  const files = dependencyFiles(file, dependencies);

  for (let current = directory; ; current = dirname(current)) {
    for (const name of configFiles) {
      files.add(join(current, name));
    }
    if (dirname(current) === current) {
      break;
    }
  }

  return files;
}

export function workspaceFiles(work = process.env.GOWORK) {
  return work && work !== "off" && work !== "auto" ? [work, work + ".sum"] : [];
}

export function explicitGoEnv(env = process.env.GOENV) {
  return env && env !== "off" ? resolve(env) : undefined;
}

// Go interprets GOFLAGS, including quoted and repeated -tags. Avoid parsing
// those flags here or embedding potential linker values in generated JS.
export function buildSelection(work = process.env.GOWORK ?? "") {
  const flags = process.env.GOFLAGS;
  const env = explicitGoEnv();
  const config = env ? statSync(env, { bigint: true, throwIfNoEntry: false }) : undefined;
  return JSON.stringify([
    work,
    flags ? createHash("sha256").update(flags).digest("hex") : "",
    env ?? process.env.GOENV,
    config && [String(config.mtimeNs), String(config.ctimeNs), String(config.size)],
  ]);
}

export function buildWatchInputs(file: string, dependencies: SourceDependencies) {
  const files = watchFiles(file, dependencies);
  const env = explicitGoEnv();
  if (env) {
    files.add(env);
  }

  for (const path of workspaceFiles()) {
    files.add(path);
  }

  return {
    watchDirs: [...new Set([...dependencies.directories, ...dependencies.embedDirectories])],
    watchFiles: [...files],
  };
}

function isFile(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile();
}

// Resolve the stable inputs once per worker revision. Re-scan source names and
// the selected workspace on each call so a new file can invalidate a warm worker.
export function sourceStampReader(file: string, dependencies: SourceDependencies) {
  const modules: string[] = [];
  const workspaces: string[] = [];

  for (let dir = dirname(file); ; dir = dirname(dir)) {
    modules.push(join(dir, "go.mod"));
    workspaces.push(join(dir, "go.work"));
    if (dir === dirname(dir)) {
      break;
    }
  }

  const files = dependencyFiles(file, dependencies);
  const embedDirectories = new Set(dependencies.embedDirectories);

  return () => {
    const work = process.env.GOWORK ?? "";
    const paths = new Set([...files, ...embedDirectories, ...workspaceFiles(work)]);
    // Only the nearest module and automatic workspace can affect this package.
    // Check their names on every call, including files created since analysis.
    const module = modules.find(isFile);
    if (module) {
      paths.add(module);
      paths.add(join(dirname(module), "go.sum"));
    }

    if (!work || work === "auto") {
      const workspace = workspaces.find(isFile);
      if (workspace) {
        paths.add(workspace);
        paths.add(workspace + ".sum");
      }
    }

    for (const directory of dependencies.directories) {
      for (const path of sourceFiles(directory)) {
        paths.add(path);
      }
    }

    const stamp = [buildSelection(work)];
    for (const path of [...paths].sort()) {
      const info = statSync(path, { bigint: true, throwIfNoEntry: false });
      if (info?.isFile() || (info?.isDirectory() && embedDirectories.has(path))) {
        stamp.push(path, String(info.mtimeNs), String(info.ctimeNs), String(info.size));
      }
    }

    return JSON.stringify(stamp);
  };
}

export function packageStamp(file: string, dependencies: SourceDependencies) {
  return sourceStampReader(file, dependencies)();
}
