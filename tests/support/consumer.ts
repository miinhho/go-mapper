import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished } from "vitest";
import { npm, root, runNode, tar } from "./process.js";

export async function copyInstallation(directory: string, name: "production" | "consumer" | "next_consumer") {
  await mkdir(directory, { recursive: true });
  execFileSync(tar, ["-xf", join(root, "tests/installed", name + ".tar"), "-C", directory]);
}

export async function consumer(name: "consumer" | "next_consumer" = "consumer") {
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
  await copyInstallation(directory, name);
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
