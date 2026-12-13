import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const tools = fileURLToPath(new URL("../go/", import.meta.url));
export const executable = process.platform === "win32" ? ".exe" : "";
let binary: string | undefined;

function packagedAnalyzer() {
  const require = createRequire(import.meta.url);
  const metadata = require("../../package.json");
  const name = "@go-content-mapper/" + process.platform + "-" + process.arch;
  // Development checkouts include a staged host binary. Only published
  // packages declare an exact optional dependency for each supported host.
  if (metadata.optionalDependencies?.[name] !== metadata.version) {
    return;
  }

  let manifest: string;
  try {
    manifest = require.resolve(name + "/package.json");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "MODULE_NOT_FOUND") {
      return;
    }
    throw error;
  }

  const installed = require(manifest);
  if (installed.name !== name || installed.version !== metadata.version) {
    return;
  }

  const path = join(dirname(manifest), "analyzer" + executable);
  return existsSync(path) ? path : undefined;
}

export function analyzer() {
  if (binary) {
    return binary;
  }

  binary = packagedAnalyzer();
  if (binary) {
    return binary;
  }

  const staged = join(tools, process.platform + "-" + process.arch, "analyzer" + executable);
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
