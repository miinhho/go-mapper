import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { optionalFile, prepareBuild, sessionFiles, type BuildOutput } from "./session.js";
import { removePublicMarkers } from "./assets.js";
import { cleanMarkers, finishBuild } from "./output.js";

async function run(command: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, command, {
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
  });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    await new Promise<void>((accept, reject) => {
      child.once("error", reject);
      child.once("exit", (status, signal) => {
        if (status === 0) {
          accept();
        } else {
          reject(new Error(`Next.js build command failed (${signal ?? status}): ${command.join(" ")}`));
        }
      });
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

function executable(name: string, command = name) {
  const require = createRequire(join(process.cwd(), "package.json"));
  const manifest = require.resolve(name + "/package.json");
  return join(dirname(manifest), require(manifest).bin[command]);
}

async function compile(directory: string, next: string, args: string[], prefix: string) {
  const files = sessionFiles(directory);
  let output: BuildOutput | undefined;
  try {
    await run([next, "build", ...args], { GO_MAPPER_NEXT_BUILD: directory });
  } finally {
    const result = await optionalFile(files.result);
    if (result) {
      output = JSON.parse(result) as BuildOutput;
      await cleanMarkers(output, prefix);
    } else {
      const dist = await optionalFile(files.dist);
      if (dist) {
        await removePublicMarkers(dist, prefix);
      }
    }
  }
  if (!output) {
    throw new Error("Next.js did not run the Go mapper production hook.");
  }
  await finishBuild(output);
}

export async function buildNext(project: string | undefined, args: string[]) {
  const next = executable("next");
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-next-"));
  const files = sessionFiles(directory);
  try {
    await run([next, "typegen"], { GO_MAPPER_NEXT_PROJECT: files.project });
    const selected = await optionalFile(files.project);
    if (!selected) {
      throw new Error("Wrap your Next.js config with withGoMapper().");
    }
    if (project !== undefined && resolve(project) !== selected) {
      throw new Error("--project must match the Next.js typescript.tsconfigPath: " + selected);
    }
    await run([executable("typescript", "tsc"), "--project", selected, "--noEmit", "--runExternalCode"]);
    const prefix = await prepareBuild(directory, selected);
    await compile(directory, next, args, prefix);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
