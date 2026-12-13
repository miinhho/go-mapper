import { readFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { init, parse } from "es-module-lexer";
import { ambiguousSource, type projectInputs } from "./inputs.js";
import type { GoImport } from "./registration.js";
import { digest } from "../prebuilt.js";

export async function relativeImports(source: string) {
  await init;
  const [imports] = parse(source);
  return imports.flatMap(({ n }) => (n && /^\.\.?\//.test(n) ? [n] : []));
}

function localPath(from: string, specifier: string) {
  return fileURLToPath(new URL(specifier, pathToFileURL(from)));
}

export async function discover({
  files,
  entries,
  ambiguous,
  out,
  project,
}: ReturnType<typeof projectInputs>) {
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

    for (const specifier of await relativeImports(text)) {
      if (!specifier.endsWith(".go")) {
        const target = localPath(output, specifier);
        if (ambiguous.has(target)) {
          throw ambiguousSource(target);
        }
        if (files.has(target)) {
          pending.add(target);
        }
        if (/(?:^|\/)\.go\/[a-f0-9]{64}\.mjs$/.test(specifier)) {
          throw new Error("Legacy Go bindings in " + output + ". Clean the output and re-emit JavaScript.");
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
