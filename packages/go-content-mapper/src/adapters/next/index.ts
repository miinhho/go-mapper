import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

interface BuildContext {
  projectDir: string;
  distDir: string;
}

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
    const checkedProject = process.env.GO_MAPPER_NEXT_CHECKED_PROJECT;
    const checkedBuild = production && checkedProject === resolve(config.typescript?.tsconfigPath ?? "tsconfig.json");
    const staging = standalone && process.env.GO_MAPPER_NEXT_STAGING;
    const rules = config.turbopack?.rules;
    if (rules?.["*.go"]) {
      throw new Error("withGoMapper owns the Next.js Turbopack *.go rule.");
    }
    return {
      ...config,
      ...(checkedBuild ? { typescript: { ...config.typescript, ignoreBuildErrors: true } } : {}),
      ...(staging ? {
        compiler: {
          ...config.compiler,
          async runAfterProductionCompile(context: BuildContext) {
            await config.compiler?.runAfterProductionCompile?.(context);
            await writeFile(staging, JSON.stringify({ ...context, tracingRoot: config.outputFileTracingRoot }));
          },
        },
      } : {}),
      serverExternalPackages: [...new Set([...(config.serverExternalPackages ?? []), "go-content-mapper"])],
      turbopack: {
        ...config.turbopack,
        rules: {
          ...rules,
          "*.go": {
            loaders: [{ loader: "go-content-mapper/turbopack-loader", options: { prebuilt: production } }],
            as: "*.js",
          },
        },
      },
    };
  };
}
