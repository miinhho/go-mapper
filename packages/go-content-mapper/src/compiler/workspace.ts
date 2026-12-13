import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { platformPackage } from "../platform/platform.js";

export const tools = fileURLToPath(new URL("../go/", import.meta.url));
export const executable = process.platform === "win32" ? ".exe" : "";
let binary: string | undefined;

// All three callers must select the same build-tagged files. The worker
// links the native IPC client through cgo even on hosts that disable it.
export function goEnvironment() {
  return { ...process.env, CGO_ENABLED: "1" };
}

export function analyzer() {
  if (binary) {
    return binary;
  }

  const staged = join(platformPackage() ?? tools, "bin", "analyzer" + executable);
  if (existsSync(staged)) {
    binary = staged;
    return binary;
  }

  const directory = mkdtempSync(join(tmpdir(), "go-mapper-analyzer-"));
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  const output = join(directory, "analyzer" + executable);

  try {
    execFileSync("go", ["build", "-mod=readonly", "-o", output, "./cmd/analyze"], {
      cwd: tools,
      env: { ...process.env, GOWORK: "off" },
      windowsHide: true,
    });
  } catch (error) {
    cleanup();
    throw error;
  }

  process.once("exit", cleanup);
  binary = output;
  return output;
}
