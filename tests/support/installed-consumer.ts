import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { root, runNode } from "./process.js";

declare module "vitest" {
  export interface ProvidedContext {
    installedConsumer?: string;
  }
}

export default async function setup(project: TestProject) {
  const npm = process.env.npm_execpath;
  if (!npm) {
    throw new Error("Set npm_execpath to npm-cli.js for the consumer suite");
  }
  const directory = await mkdtemp(join(tmpdir(), "go mapper install-"));
  const cleanup = () => rm(directory, { recursive: true, force: true, maxRetries: 4 });

  try {
    await installConsumer(directory, npm);
    project.provide("installedConsumer", directory);
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function installConsumer(directory: string, npm: string) {
  function run(args: string[], cwd = directory) {
    const result = runNode(args, { cwd });
    if (result.status !== 0) {
      throw new Error(
        `npm ${args[1]} failed (${result.signal ?? result.status})\n${result.stdout}${result.stderr}`,
      );
    }
    return result.stdout.trim();
  }

  const archive = run(
    [npm, "pack", "--pack-destination", directory],
    join(root, "packages/go-content-mapper"),
  );
  const { devDependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "fixture",
      private: true,
      scripts: { build: "go-mapper build" },
      type: "module",
      devDependencies: {
        typescript: devDependencies.typescript,
        "@types/node": devDependencies["@types/node"],
      },
    }),
  );
  run([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline", "./" + archive]);
}
