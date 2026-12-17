import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inject, expect, onTestFinished } from "vitest";
import { installConsumer } from "./installed-consumer.js";
import { npm, runNode } from "./process.js";

export async function consumer() {
  const directory = await mkdtemp(join(tmpdir(), "go mapper consumer-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 4 }));
  const put = async (name: string, source: string) => {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
  };
  const run = (args: string[], cwd = directory) => {
    const result = runNode(args, { cwd });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const installed = inject("installedConsumer");
  if (installed) {
    await cp(installed, directory, { recursive: true, verbatimSymlinks: true });
  } else {
    // Direct Vitest runs can select one file without the E2E global setup.
    await installConsumer(directory);
  }
  await put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        types: ["node"],
        module: "NodeNext",
        target: "ESNext",
        strict: true,
        rootDir: "src",
        outDir: "dist",
      },
      include: ["src/**/*.ts", "src/**/*.mts"],
      contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    }),
  );
  const mod = "module example.org/service\n\ngo 1.26.0\n";
  await put("go.mod", mod);
  const require = createRequire(join(directory, "package.json"));
  return {
    directory,
    put,
    npm,
    async goModulePlugin() {
      const plugin: typeof import("go-content-mapper/esbuild") = await import(
        pathToFileURL(require.resolve("go-content-mapper/esbuild")).href
      );
      return plugin.goModulePlugin();
    },
    async vitePlugin() {
      const plugin: typeof import("go-content-mapper/vite") = await import(
        pathToFileURL(require.resolve("go-content-mapper/vite")).href
      );
      return plugin.goModulePlugin();
    },
    build: (...args: string[]) => run([npm, "run", "build", "--", ...args]),
    run,
    mod,
    read: (name: string) => readFile(join(directory, name), "utf8"),
    tsc: (...args: string[]) =>
      run([join(directory, "node_modules/typescript/bin/tsc"), "--runExternalCode", ...args]),
    dev: () => run(["--import", "go-content-mapper/register", "src/main.ts"]),
  };
}
