import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

interface Config {
  compilerOptions: {
    rootDir?: string;
    outDir?: string;
    noEmit?: boolean;
    emitDeclarationOnly?: boolean;
    sourceMap?: boolean;
    mapRoot?: string;
  };
}

export function projectFiles(project?: string) {
  let config = resolve(project ?? "tsconfig.json");
  if (statSync(config).isDirectory()) config = join(config, "tsconfig.json");
  const cwd = dirname(config);
  const compiler = join(dirname(createRequire(config).resolve("typescript/package.json")), "bin/tsc");
  const query = (flag: string) => {
    try {
      return execFileSync(
        process.execPath,
        [compiler, "-p", config, "--runExternalCode", "--pretty", "false", flag],
        { cwd, encoding: "utf8", stdio: "pipe", maxBuffer: 32 * 1024 * 1024, windowsHide: true },
      );
    } catch (error) {
      if (error instanceof Error && "stdout" in error && error.stdout)
        throw new Error(String(error.stdout), { cause: error });
      throw error;
    }
  };
  const { compilerOptions: options } = JSON.parse(query("--showConfig")) as Config;
  if (!options.outDir || options.noEmit || options.emitDeclarationOnly)
    throw new Error("go-mapper build requires JavaScript emit and an outDir in " + config);
  if (options.mapRoot) throw new Error("Custom mapRoot is unsupported. Use adjacent or inline source maps.");
  const out = resolve(cwd, options.outDir);
  const root = resolve(cwd, options.rootDir ?? ".");
  if (root === out) throw new Error("Use a separate TypeScript outDir");
  const files = [];
  const seen = new Set<string>();
  // Include transitive imports, even when the config only lists an entry point.
  for (const source of query("--listFilesOnly").split(/\r?\n/)) {
    if (!isAbsolute(source) || /\.d\.[cm]?ts$/i.test(source) || !/\.(?:[cm]?ts|tsx|[cm]?js)$/i.test(source))
      continue;
    const name = relative(root, source);
    if (isAbsolute(name) || name.startsWith(".." + sep) || name.split(sep).includes("node_modules")) continue;
    const output = join(out, name.replace(/\.(m|c)?(?:ts|tsx|js)$/i, ".$1js"));
    if (seen.has(output)) continue;
    seen.add(output);
    if (!existsSync(output)) throw new Error("Missing " + output + ". Run tsc before go-mapper build.");
    files.push({ source, output });
  }
  return { out, root, files, sourceMap: options.sourceMap };
}
