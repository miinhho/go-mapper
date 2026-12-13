import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isStringLiteralLikeNode } from "typescript/ast/is";
import { API } from "typescript/sync";
import { configFiles } from "../compiler/sources.js";

const ignored = new Set(["node_modules", "vendor", "testdata"]);

// openProject runs before transforms. A private Go alias is inlined in the
// generated signature, so TypeScript cannot discover its file from that signature.
function collectImports(parser: API, path: string, source: string, packages: Set<string>) {
  using file = parser.createSourceFile(path, source);
  for (const specifier of file.sourceFile.imports) {
    if (!isStringLiteralLikeNode(specifier)) {
      continue;
    }

    const name = specifier.text;
    if ((name.startsWith("../") || name.startsWith("./")) && name.endsWith(".go")) {
      const imported = resolve(dirname(path), name);
      if (statSync(imported, { throwIfNoEntry: false })?.isFile()) {
        packages.add(dirname(imported));
      }
    }
  }
}

export function watchGoSources(configFileName?: string) {
  if (!configFileName) {
    return { configIdentity: "inferred", watchedFiles: [] };
  }

  const watchedFiles: string[] = [];
  const visited = new Set<string>();
  const packages = new Set<string>();
  let parser: API | undefined;
  const visit = (directory: string, project: boolean) => {
    if (visited.has(directory)) {
      return;
    }

    visited.add(directory);
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && project && !item.name.startsWith(".") && !ignored.has(item.name)) {
        visit(path, true);
      } else if (item.isFile() && (item.name.endsWith(".go") || configFiles.includes(item.name))) {
        watchedFiles.push(path);
      } else if (project && item.isFile() && /\.[cm]?[jt]sx?$/.test(item.name)) {
        const source = readFileSync(path);
        if (!source.includes(".go")) {
          continue;
        }
        parser ??= new API();
        collectImports(parser, path, source.toString(), packages);
      }
    }
  };
  try {
    visit(resolve(dirname(configFileName)), true);
  } finally {
    parser?.close();
  }

  for (const directory of packages) {
    visit(directory, false);
  }

  watchedFiles.sort();
  const hash = createHash("sha256");

  for (const path of watchedFiles) {
    hash.update(JSON.stringify(path));
    hash.update(readFileSync(path));
  }

  return { configIdentity: hash.digest("hex"), watchedFiles };
}
