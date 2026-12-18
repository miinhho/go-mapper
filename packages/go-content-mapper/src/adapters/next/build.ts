import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { finishBuild } from "./standalone.js";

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

async function configuration(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Missing Next.js build information. Wrap your Next.js config with withGoMapper().");
    }
    throw error;
  }
}

export async function buildNext(project: string | undefined, args: string[]) {
  const require = createRequire(join(process.cwd(), "package.json"));
  // Use the application's installed binaries, including when several versions exist in a workspace.
  function executable(name: string, command: string) {
    const manifest = require.resolve(name + "/package.json");
    return join(dirname(manifest), require(manifest).bin[command]);
  }
  const next = executable("next", "next");
  const tsc = executable("typescript", "tsc");
  const scratch = await mkdtemp(join(tmpdir(), "go-mapper-next-"));
  const staging = join(scratch, "output.json");
  const config = join(scratch, "project");
  try {
    await run([next, "typegen"], { GO_MAPPER_NEXT_PROJECT: config });
    const selected = await configuration(config);
    if (project !== undefined && resolve(project) !== selected) {
      throw new Error("--project must match the Next.js typescript.tsconfigPath: " + selected);
    }
    await run([tsc, "--project", selected, "--noEmit", "--runExternalCode"]);
    await run([next, "build", ...args], {
      GO_MAPPER_NEXT_CHECKED_PROJECT: selected,
      GO_MAPPER_NEXT_STAGING: staging,
    });
    await finishBuild(JSON.parse(await configuration(staging)));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
