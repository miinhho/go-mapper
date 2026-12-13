import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createFilesMatcher, parseTsconfig } from "get-tsconfig";

export interface BuildOptions {
  project?: string;
  rootDir?: string;
  outDir?: string;
}

function* outputs(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", ".go", ".go-mapper-lock"].includes(entry.name)) {
        yield* outputs(file);
      }
    } else if (entry.isFile() && /\.[cm]?js$/.test(entry.name)) {
      yield file;
    }
  }
}

export function projectInputs(options: BuildOptions) {
  let path = resolve(options.project ?? "tsconfig.json");
  if (statSync(path).isDirectory()) {
    path = join(path, "tsconfig.json");
  }

  const config = parseTsconfig(path);
  const matches = createFilesMatcher({ path, config });
  const project = dirname(path);
  const compiler = config.compilerOptions ?? {};
  const out = options.outDir ? resolve(options.outDir) : resolve(project, compiler.outDir ?? "dist");
  // SWC can retain the input directory prefix or strip it.
  const roots = options.rootDir
    ? [resolve(options.rootDir)]
    : [...new Set([project, resolve(project, compiler.rootDir ?? "src")])];
  if (roots.includes(out)) {
    throw new Error("Use a separate output directory");
  }

  const missing = new Error(
    "Missing JavaScript output in " + out + ". Run tsc or SWC before go-mapper build.",
  );
  if (!existsSync(out)) {
    throw missing;
  }

  const files = new Map<string, string>();
  const entries = new Set<string>();

  for (const output of outputs(out)) {
    const stem = relative(out, output).replace(/\.[cm]?js$/, "");
    const extensions = output.endsWith(".cjs")
      ? [".cts", ".ts"]
      : output.endsWith(".mjs")
        ? [".mts", ".ts", ".tsx"]
        : [".ts", ".tsx", ".mts"];
    if (compiler.allowJs) {
      extensions.push(".js", ".mjs", ".cjs");
    }

    const candidates = roots
      .flatMap((root) => extensions.map((ext) => join(root, stem + ext)))
      .filter((file) => !file.startsWith(out + sep) && statSync(file, { throwIfNoEntry: false })?.isFile());
    const included = candidates.filter((file) => matches(file));
    const sources = included.length ? included : candidates;
    if (sources.length > 1) {
      throw new Error("Ambiguous sources for " + output + ". Specify --root-dir.");
    }
    if (sources.length) {
      files.set(output, sources[0]);
    }
    if (included.length) {
      entries.add(output);
    }
  }
  if (!entries.size) {
    throw missing;
  }

  return { files, entries, out, project };
}
