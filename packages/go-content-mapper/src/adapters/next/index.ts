import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markerQuery, markerRule } from "./assets.js";
import { compileImports } from "./production.js";
import { sessionFiles, type BuildOutput, type BuildRequest, type LoaderOptions } from "./session.js";

const { PHASE_PRODUCTION_BUILD } = createRequire(import.meta.url)("next/constants");

const loader = fileURLToPath(new URL("../turbopack-loader.js", import.meta.url));

type BuildContext = Pick<BuildOutput, "projectDir" | "distDir">;

// Importing Next's full declarations augments NodeJS.ProcessEnv for unrelated adapters.
interface Config {
  compiler?: { runAfterProductionCompile?(context: BuildContext): Promise<void> };
  distDir?: string;
  output?: "standalone" | "export";
  outputFileTracingRoot?: string;
  serverExternalPackages?: string[];
  turbopack?: { rules?: Record<string, unknown> };
  typescript?: { ignoreBuildErrors?: boolean; tsconfigPath?: string };
}

function goRules(rules: Record<string, unknown> = {}, build?: LoaderOptions) {
  if (rules["*.go"]) {
    throw new Error("withGoMapper owns the Next.js Turbopack *.go rule.");
  }
  const result = { ...rules };
  if (build) {
    const existing = rules[markerRule] ?? [];
    result[markerRule] = [
      { condition: { query: markerQuery }, loaders: [{ loader, options: { marker: true } }], type: "asset" },
      ...(Array.isArray(existing) ? existing : [existing]),
    ];
  }
  result["*.go"] = [
    { condition: { not: "node" }, loaders: [{ loader, options: { unsupported: true } }], as: "*.js" },
    { condition: "node", loaders: [{ loader, options: build ? { build } : {} }], as: "*.js" },
  ];
  return result;
}

async function production(config: Config, project: string, directory: string) {
  const files = sessionFiles(directory);
  const request: BuildRequest = JSON.parse(await readFile(files.request, "utf8"));
  if (request.project !== project) {
    throw new Error("Next.js changed typescript.tsconfigPath after the Go mapper type check.");
  }
  // Compilation may fail after emitting assets but before calling the hook.
  await writeFile(files.dist, resolve(config.distDir ?? ".next"));
  async function runAfterProductionCompile(context: BuildContext) {
    const { projectDir, distDir } = context;
    const manifest = await compileImports(request.loader, request.isolate, projectDir, distDir);
    const output: BuildOutput = { projectDir, distDir, manifest };
    if (config.output === "standalone") {
      output.standaloneRoot = config.outputFileTracingRoot ?? projectDir;
    }
    await writeFile(files.result, JSON.stringify(output));
    await config.compiler?.runAfterProductionCompile?.(context);
  }
  return { loader: request.loader, runAfterProductionCompile };
}

function requireBuildCommand(): never {
  throw new Error("Use go-mapper next build to build this Next.js app.");
}

export function withGoMapper<T extends object, Context = { defaultConfig: Config }>(
  input: (T & Config) | ((phase: string, context: Context) => (T & Config) | Promise<T & Config>),
) {
  return async (phase: string, context: Context) => {
    const config = typeof input === "function" ? await input(phase, context) : input;
    const project = resolve(config.typescript?.tsconfigPath ?? "tsconfig.json");
    if (process.env.GO_MAPPER_NEXT_PROJECT) {
      await writeFile(process.env.GO_MAPPER_NEXT_PROJECT, project);
    }
    const compiling = phase === PHASE_PRODUCTION_BUILD;
    const directory = compiling && process.env.GO_MAPPER_NEXT_BUILD;
    const build = directory ? await production(config, project, directory) : undefined;
    const rules = goRules(config.turbopack?.rules, build?.loader);
    const serverExternalPackages = new Set(config.serverExternalPackages);
    serverExternalPackages.add("go-content-mapper");
    const wrapped = {
      ...config,
      serverExternalPackages: [...serverExternalPackages],
      turbopack: { ...config.turbopack, rules },
    };
    if (compiling) {
      wrapped.compiler = {
        ...config.compiler,
        runAfterProductionCompile: build?.runAfterProductionCompile ?? requireBuildCommand,
      };
    }
    if (build) {
      wrapped.typescript = { ...config.typescript, ignoreBuildErrors: true };
    }
    return wrapped;
  };
}
