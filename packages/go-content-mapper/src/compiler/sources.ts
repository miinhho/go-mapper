import { readdirSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import type { SourceDependencies } from "../contract.js";

export const configFiles = ["go.mod", "go.sum", "go.work", "go.work.sum"];

const goSourceExtensions = new Set([
  ".go",
  ".s",
  ".S",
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
      .filter((name) => goSourceExtensions.has(extname(name)))
      .map((name) => join(directory, name));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }
}

function watchFiles(file: string, dependencies: SourceDependencies) {
  const directory = dirname(file);
  const files = new Set(dependencies.files);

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

export function buildWatchInputs(file: string, dependencies: SourceDependencies) {
  const files = watchFiles(file, dependencies);
  for (const path of workspaceFiles()) {
    files.add(path);
  }

  return {
    watchDirs: [...new Set([...dependencies.directories, ...dependencies.embedDirectories])],
    watchFiles: [...files],
  };
}

// Resolve the stable inputs once per worker revision. Re-scan source names and
// the selected workspace on each call so a new file can invalidate a warm worker.
export function sourceStampReader(file: string, dependencies: SourceDependencies) {
  const files = watchFiles(file, dependencies);
  const embedDirectories = new Set(dependencies.embedDirectories);

  return () => {
    const work = process.env.GOWORK ?? "";
    const paths = new Set([...files, ...embedDirectories, ...workspaceFiles(work)]);
    for (const directory of dependencies.directories) {
      for (const path of sourceFiles(directory)) {
        paths.add(path);
      }
    }

    const stamp = [work];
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
