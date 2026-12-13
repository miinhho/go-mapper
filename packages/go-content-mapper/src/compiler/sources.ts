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

export function buildWatchInputs(file: string, dependencies: SourceDependencies) {
  return {
    watchDirs: [...new Set([...dependencies.directories, ...dependencies.embedDirectories])],
    watchFiles: [...watchFiles(file, dependencies)],
  };
}

export function packageStamp(file: string, dependencies: SourceDependencies) {
  const files = watchFiles(file, dependencies);

  for (const directory of dependencies.directories) {
    for (const path of sourceFiles(directory)) {
      files.add(path);
    }
  }

  const embedDirectories = new Set(dependencies.embedDirectories);
  const paths = [...new Set([...files, ...embedDirectories])].sort();
  return JSON.stringify(
    paths.flatMap((path) => {
      const info = statSync(path, { bigint: true, throwIfNoEntry: false });
      if (!info || !(info.isFile() || (info.isDirectory() && embedDirectories.has(path)))) {
        return [];
      }

      return [[path, String(info.mtimeNs), String(info.ctimeNs), String(info.size)]];
    }),
  );
}
