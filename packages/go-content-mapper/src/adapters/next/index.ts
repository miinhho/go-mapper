import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { markerQuery, markerRule } from "./assets.js";
import { compileImports } from "./production.js";
import type { NextBuildOutput } from "./standalone.js";

interface BuildContext {
  projectDir: string;
  distDir: string;
}

const loader = fileURLToPath(new URL("../turbopack-loader.js", import.meta.url));

interface Config {
  compiler?: { runAfterProductionCompile?(context: BuildContext): Promise<void> };
  output?: "standalone" | "export";
  outputFileTracingRoot?: string;
  serverExternalPackages?: string[];
  turbopack?: { rules?: Record<string, unknown> };
  typescript?: { ignoreBuildErrors?: boolean; tsconfigPath?: string };
}

export function withGoMapper<T extends object, Context>(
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
    const checkedBuild = production && process.env.GO_MAPPER_NEXT_CHECKED_PROJECT === project;
    const staging = production && process.env.GO_MAPPER_NEXT_STAGING;
    if (staging && !checkedBuild) {
      throw new Error("Next.js changed typescript.tsconfigPath after the Go mapper type check.");
    }
    const rules = config.turbopack?.rules;
    if (rules?.["*.go"]) {
      throw new Error("withGoMapper owns the Next.js Turbopack *.go rule.");
    }
    const userMarkerRule = rules?.[markerRule];
    const markerRules = Array.isArray(userMarkerRule) ? userMarkerRule : [userMarkerRule].filter(Boolean);
    const build = production ? productionBuild() : undefined;
    return {
      ...config,
      ...(checkedBuild ? { typescript: { ...config.typescript, ignoreBuildErrors: true } } : {}),
      ...(build
        ? {
            compiler: {
              ...config.compiler,
              async runAfterProductionCompile(context: BuildContext) {
                const output = await compileImports(build, context.projectDir, context.distDir);
                await config.compiler?.runAfterProductionCompile?.(context);
                if (staging) {
                  const result: NextBuildOutput = {
                    ...context,
                    ...output,
                    tracingRoot: config.outputFileTracingRoot,
                    standalone,
                  };
                  await writeFile(staging, JSON.stringify(result));
                }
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

function productionBuild() {
  // A fresh loader option makes cached Go modules register again on each build.
  const id = randomUUID();
  const imports = join(tmpdir(), `go-mapper-next-imports-${id}`);
  mkdirSync(imports, { mode: 0o700 });
  process.once("exit", () => rmSync(imports, { recursive: true, force: true }));
  return { imports, manifest: `bindings-${id}.json` };
}
