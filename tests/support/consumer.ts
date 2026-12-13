import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished } from "vitest";
import { root, runNode } from "./process.js";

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
  const npm = process.env.npm_execpath;
  if (!npm) {
    throw new Error("Run the consumer suite through npm");
  }
  const packageDir = join(root, "packages/go-content-mapper");
  const archive = run([npm, "pack", "--silent", "--pack-destination", directory], packageDir);
  await put(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      scripts: { build: "go-mapper build" },
      type: "module",
      devDependencies: { typescript: "7.1.1-rc" },
    }),
  );
  run([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline", "./" + archive]);
  await put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { module: "NodeNext", target: "ESNext", strict: true, rootDir: "src", outDir: "dist" },
      include: ["src/**/*.ts", "src/**/*.mts"],
      contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    }),
  );
  const mod = "module example.org/service\n\ngo 1.26.0\n";
  await put("go.mod", mod);
  return {
    directory,
    put,
    npm,
    build: (...args: string[]) => run([npm, "run", "build", "--", ...args]),
    run,
    mod,
    read: (name: string) => readFile(join(directory, name), "utf8"),
    tsc: (...args: string[]) =>
      run([join(directory, "node_modules/typescript/bin/tsc"), "--runExternalCode", ...args]),
    dev: () => run(["--import", "go-content-mapper/register", "src/main.ts"]),
  };
}
