import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markerQuery, markerRule } from "./assets.js";
import { compileImports, type BuildInput } from "./production.js";
import type { NextBuildOutput } from "./standalone.js";

const loader = fileURLToPath(new URL("../turbopack-loader.js", import.meta.url));

type BuildContext = Pick<NextBuildOutput, "projectDir" | "distDir">;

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

export function withGoMapper<T extends object, Context = { defaultConfig: Config }>(
  input: (T & Config) | ((phase: string, context: Context) => (T & Config) | Promise<T & Config>),
) {
  return async (phase: string, context: Context) => {
    const config = typeof input === "function" ? await input(phase, context) : input;
    const production = phase === "phase-production-build";
    const standalone = production && config.output === "standalone";
    const project = resolve(config.typescript?.tsconfigPath ?? "tsconfig.json");
    if (process.env.GO_MAPPER_NEXT_PROJECT) {
      await writeFile(process.env.GO_MAPPER_NEXT_PROJECT, project);
    }
    const scratch = production && process.env.GO_MAPPER_NEXT_BUILD;
    const snapshot: BuildInput | undefined = scratch
      ? JSON.parse(await readFile(join(scratch, "input.json"), "utf8"))
      : undefined;
    if (snapshot && scratch) {
      if (snapshot.project !== project) {
        throw new Error("Next.js changed typescript.tsconfigPath after the Go mapper type check.");
      }
      await writeFile(join(scratch, "dist"), resolve(config.distDir ?? ".next"));
    }
    const build = snapshot?.build;
    const rules = config.turbopack?.rules;
    if (rules?.["*.go"]) {
      throw new Error("withGoMapper owns the Next.js Turbopack *.go rule.");
    }
    const userMarkerRule = rules?.[markerRule] ?? [];
    const markerRules = Array.isArray(userMarkerRule) ? userMarkerRule : [userMarkerRule];
    return {
      ...config,
      ...(build ? { typescript: { ...config.typescript, ignoreBuildErrors: true } } : {}),
      ...(production
        ? {
            compiler: {
              ...config.compiler,
              async runAfterProductionCompile(context: BuildContext) {
                if (!snapshot || !scratch) {
                  throw new Error("Use go-mapper next build to build this Next.js app.");
                }
                const manifest = await compileImports(snapshot, context.projectDir, context.distDir);
                const result: NextBuildOutput = {
                  ...context,
                  manifest,
                  tracingRoot: config.outputFileTracingRoot,
                  standalone,
                };
                await writeFile(join(scratch, "output.json"), JSON.stringify(result));
                await config.compiler?.runAfterProductionCompile?.(context);
              },
            },
          }
        : {}),
      serverExternalPackages: [...new Set([...(config.serverExternalPackages ?? []), "go-content-mapper"])],
      turbopack: {
        ...config.turbopack,
        rules: {
          ...rules,
          ...(build
            ? {
                [markerRule]: [
                  {
                    condition: { query: markerQuery },
                    loaders: [{ loader, options: { marker: true } }],
                    type: "asset",
                  },
                  ...markerRules,
                ],
              }
            : {}),
          "*.go": [
            { condition: { not: "node" }, loaders: [{ loader, options: { unsupported: true } }], as: "*.js" },
            { condition: "node", loaders: [{ loader, options: build ? { build } : {} }], as: "*.js" },
          ],
        },
      },
    };
  };
}
