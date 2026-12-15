import { readFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isCallExpression, isStringLiteralLikeNode, SyntaxKind } from "typescript/ast";
import type { API } from "typescript/sync";
import { ambiguousSource, type projectInputs } from "./inputs.js";
import type { GoImport } from "./registration.js";
import { digest } from "../prebuilt.js";

export function relativeImports(api: API, path: string, source: string) {
  using file = api.createSourceFile(path, source);
  const specifiers = file.sourceFile.imports.filter(isStringLiteralLikeNode).filter((node) => {
    if (!/^\.\.?\//.test(node.text)) {
      return false;
    }
    // TypeScript also collects require() calls and type references in JSDoc.
    const { parent } = node;
    return (
      parent.kind === SyntaxKind.ImportDeclaration ||
      parent.kind === SyntaxKind.ExportDeclaration ||
      (isCallExpression(parent) && parent.expression.kind === SyntaxKind.ImportKeyword)
    );
  });
  // TypeScript groups dynamic imports after static imports.
  return specifiers.sort((a, b) => a.pos - b.pos).map((node) => node.text);
}

function localPath(from: string, specifier: string) {
  return fileURLToPath(new URL(specifier, pathToFileURL(from)));
}

export async function discover(
  api: API,
  { files, entries, ambiguous, out, project }: ReturnType<typeof projectInputs>,
) {
  const imports: GoImport[] = [];
  const bindings = new Map<string, string>();
  // Follow transitive emitted imports even in projects listing only entry files.
  const pending = new Set(entries);

  for (const output of pending) {
    const source = files.get(output);
    if (source === undefined) {
      throw new Error("Missing source for emitted file: " + output);
    }

    const text = await readFile(output, "utf8");
    if (
      /\brequire\(["'][.]{1,2}\/[^"'\n]+\.go["']\)/.test(text) &&
      (output.endsWith(".cjs") || text.includes("Object.defineProperty(exports,"))
    ) {
      throw new Error("Go imports require Node ESM output: " + output);
    }

    const importer = relative(out, output).split(sep).join("/");

    for (const specifier of relativeImports(api, output, text)) {
      if (!specifier.endsWith(".go")) {
        const target = localPath(output, specifier);
        if (ambiguous.has(target)) {
          throw ambiguousSource(target);
        }
        if (files.has(target)) {
          pending.add(target);
        }
        continue;
      }

      const path = relative(project, localPath(source, specifier)).split(sep).join("/");
      const binding = digest(path) + ".mjs";
      bindings.set(binding, path);
      imports.push({ importer, specifier, binding });
    }
  }

  return { imports, bindings };
}
