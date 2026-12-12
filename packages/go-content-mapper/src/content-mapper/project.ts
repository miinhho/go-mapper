import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";
import { configFiles } from "../compiler/sources.js";

const ignored = new Set(["node_modules", "vendor", "testdata"]);

// openProject runs before transforms. A private Go alias is inlined in the
// generated signature, so TypeScript cannot discover its file from that signature.
function collectImports(path: string, packages: Set<string>) {
  const source = readFileSync(path);
  if (!source.includes(".go")) return;
  const scanner = createScanner(true, undefined, source.toString());
  let previous = SyntaxKind.Unknown;
  let beforePrevious = SyntaxKind.Unknown;
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFile; token = scanner.scan()) {
    if (
      token === SyntaxKind.StringLiteral &&
      (previous === SyntaxKind.FromKeyword ||
        previous === SyntaxKind.ImportKeyword ||
        (previous === SyntaxKind.OpenParenToken && beforePrevious === SyntaxKind.ImportKeyword))
    ) {
      const name = scanner.getTokenValue();
      if ((name.startsWith("../") || name.startsWith("./")) && name.endsWith(".go")) {
        const file = resolve(dirname(path), name);
        if (statSync(file, { throwIfNoEntry: false })?.isFile()) packages.add(dirname(file));
      }
    }
    beforePrevious = previous;
    previous = token;
  }
}

export function watchGoSources(configFileName?: string) {
  if (!configFileName) return { configIdentity: "inferred", watchedFiles: [] };
  const watchedFiles: string[] = [];
  const visited = new Set<string>();
  const packages = new Set<string>();
  const visit = (directory: string, project: boolean) => {
    if (visited.has(directory)) return;
    visited.add(directory);
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      if (item.isDirectory() && project && !item.name.startsWith(".") && !ignored.has(item.name)) {
        visit(path, true);
      } else if (item.isFile() && (item.name.endsWith(".go") || configFiles.includes(item.name))) {
        watchedFiles.push(path);
      } else if (project && item.isFile() && /\.[cm]?[jt]sx?$/.test(item.name)) {
        collectImports(path, packages);
      }
    }
  };
  visit(resolve(dirname(configFileName)), true);
  for (const directory of packages) visit(directory, false);
  watchedFiles.sort();
  const hash = createHash("sha256");
  for (const path of watchedFiles) {
    hash.update(JSON.stringify(path));
    hash.update(readFileSync(path));
  }
  return { configIdentity: hash.digest("hex"), watchedFiles };
}
