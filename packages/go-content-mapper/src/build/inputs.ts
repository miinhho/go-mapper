import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { type API, formatDiagnostics } from "typescript/sync";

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

function sourceExtensions(outputExtension: string) {
  switch (outputExtension) {
    case ".mjs":
      return [".mts"];
    case ".cjs":
      return [".cts"];
    default:
      return [".ts", ".tsx"];
  }
}

// Prefer the standard tsc extension pair. SWC can also emit .mjs from .ts,
// so keep nonstandard pairs as a fallback for a custom output extension.
function sourcesFor(
  output: string,
  roots: string[],
  out: string,
  allowJs: boolean,
  matches: (file: string) => boolean,
) {
  const extension = extname(output);
  const stem = relative(out, output).slice(0, -extension.length);
  const native = sourceExtensions(extension);
  const extensions = [".ts", ".tsx", ".mts", ".cts"];
  if (allowJs) {
    native.push(extension);
    extensions.push(".js", ".mjs", ".cjs");
  }

  const candidates = roots
    .flatMap((root) => extensions.map((ext) => join(root, stem + ext)))
    .filter((file) => !file.startsWith(out + sep) && statSync(file, { throwIfNoEntry: false })?.isFile());
  const included = candidates.filter(matches);
  const sources = included.length ? included : candidates;
  const paired = sources.filter((file) => native.includes(extname(file)));
  return { sources: paired.length ? paired : sources, entry: included.length > 0 };
}

export function projectInputs(api: API, options: BuildOptions) {
  let path = resolve(options.project ?? "tsconfig.json");
  if (statSync(path).isDirectory()) {
    path = join(path, "tsconfig.json");
  }

  const { options: compiler, fileNames, errors } = api.parseConfigFile(path);
  // TS18068 asks for --runExternalCode. Discovery only needs file names and
  // compiler options, so leave configured content mappers disabled.
  const configErrors = errors.filter((error) => error.code !== 18068);
  if (configErrors.length) {
    throw new Error(formatDiagnostics(configErrors, api));
  }
  const included = new Set(fileNames.map((file) => api.getCanonicalFileName(normalize(file))));
  const matches = (file: string) => included.has(api.getCanonicalFileName(file));
  const project = dirname(path);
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
  const ambiguous = new Set<string>();

  for (const output of outputs(out)) {
    const { sources, entry } = sourcesFor(output, roots, out, !!compiler.allowJs, matches);
    if (sources.length > 1) {
      if (entry) {
        throw ambiguousSource(output);
      }

      // Excluded files only matter when an emitted import reaches them.
      ambiguous.add(output);
      continue;
    }

    if (sources.length) {
      files.set(output, sources[0]);
    }
    if (entry) {
      entries.add(output);
    }
  }

  if (!entries.size) {
    throw missing;
  }

  return { files, entries, ambiguous, out, project };
}

export function ambiguousSource(output: string) {
  return new Error("Ambiguous sources for " + output + ". Specify --root-dir.");
}
