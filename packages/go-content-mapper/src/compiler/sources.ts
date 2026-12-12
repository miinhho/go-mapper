import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import type { SourceDependencies } from "../contract.js";

const configFiles = ["go.mod", "go.sum", "go.work", "go.work.sum"];
const ignored = new Set(["node_modules", "vendor", "testdata"]);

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
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

export function packageStamp(file: string, dependencies: SourceDependencies) {
  const directory = dirname(file);
  const files = [...dependencies.files, ...dependencies.directories.flatMap(sourceFiles)];
  for (let current = directory; ; current = dirname(current)) {
    for (const name of configFiles) files.push(join(current, name));
    if (dirname(current) === current) break;
  }
  return JSON.stringify(
    [...new Set(files)].sort().flatMap((path) => {
      const info = statSync(path, { bigint: true, throwIfNoEntry: false });
      return info?.isFile() ? [[path, String(info.mtimeNs), String(info.ctimeNs), String(info.size)]] : [];
    }),
  );
}

export function watchGoSources(configFileName?: string) {
  if (!configFileName) return { configIdentity: "inferred", watchedFiles: [] };
  const watchedFiles: string[] = [];
  const visit = (directory: string) => {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && !item.name.startsWith(".") && !ignored.has(item.name)) {
        visit(path);
      } else if (item.isFile() && (item.name.endsWith(".go") || configFiles.includes(item.name))) {
        watchedFiles.push(path);
      }
    }
  };
  visit(dirname(configFileName));
  watchedFiles.sort();
  const hash = createHash("sha256");
  for (const path of watchedFiles) {
    hash.update(JSON.stringify(path));
    hash.update(readFileSync(path));
  }
  return { configIdentity: hash.digest("hex"), watchedFiles };
}
