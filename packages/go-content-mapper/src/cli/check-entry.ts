import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

function findProject(entry: string) {
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    const project = join(directory, "tsconfig.json");
    if (existsSync(project)) {
      return project;
    }
    if (directory === dirname(directory)) {
      throw new Error(`No tsconfig.json found for ${entry}`);
    }
  }
}

export async function checkEntry(entry: string, explicitProject?: string) {
  const project = explicitProject ? resolve(explicitProject) : findProject(entry);
  const require = createRequire(import.meta.url);
  const compiler = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  const options = ["--noEmit", "--runExternalCode", "--pretty", "false"];

  try {
    // Keep the included-file list separate from diagnostic output.
    const { stdout } = await run(process.execPath, [compiler, ...options, "--listFilesOnly", "-p", project], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!stdout.split(/\r?\n/).some((line) => line !== "" && resolve(line) === entry)) {
      throw new Error(`TypeScript project ${project} does not include ${entry}`);
    }

    await run(process.execPath, [compiler, ...options, "-p", project], { windowsHide: true });
    return project;
  } catch (error) {
    if (error instanceof Error && "stdout" in error && "stderr" in error) {
      const diagnostics = `${error.stdout}${error.stderr}`.trim();
      throw new Error(diagnostics || error.message, { cause: error });
    }

    throw error;
  }
}
