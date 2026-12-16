import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { platformPackage } from "../platform/platform.js";

export const executable = process.platform === "win32" ? ".exe" : "";
const tools = fileURLToPath(new URL("../go/", import.meta.url));
export const staleRevisionExitCode = 3;
let environment: NodeJS.ProcessEnv | undefined;

export function analyzer() {
  const binary = join(platformPackage() ?? tools, "bin", "analyzer" + executable);
  if (!existsSync(binary)) {
    throw new Error(
      "Missing Go analyzer at " +
        binary +
        ". Reinstall go-content-mapper with optional dependencies enabled.",
    );
  }
  return binary;
}

export function runtimeDirectory() {
  const host = platformPackage();
  return host ? join(host, "go", "runtime") : join(tools, "runtime");
}

// Analysis, editor sessions and builds must agree on build tags and workspace
// selection, including defaults from the user's Go environment file.
export function goEnvironment(): NodeJS.ProcessEnv {
  if (!environment) {
    const output = execFileSync(analyzer(), ["--environment"], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const defaults = JSON.parse(output) as NodeJS.ProcessEnv;
    environment = Object.freeze({ ...process.env, ...defaults });
  }
  return environment;
}
