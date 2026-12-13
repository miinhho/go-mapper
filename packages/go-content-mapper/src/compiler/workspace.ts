import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const tools = fileURLToPath(new URL("../go/", import.meta.url));
export const executable = process.platform === "win32" ? ".exe" : "";
let binary: string | undefined;

export function analyzer() {
  if (binary) {
    return binary;
  }

  const staged = join(tools, process.platform + "-" + process.arch, "analyzer" + executable);
  if (existsSync(staged)) {
    return staged;
  }

  const directory = mkdtempSync(join(tmpdir(), "go-mapper-analyzer-"));
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, "analyzer" + executable);
  execFileSync("go", ["build", "-mod=readonly", "-o", output, "./cmd/analyze"], {
    cwd: tools,
    env: { ...process.env, GOWORK: "off" },
    windowsHide: true,
  });
  binary = output;
  return output;
}
