import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Deployment tests run with an empty PATH. Bazel's Node wrapper needs a shell.
export const node = process.env.JS_BINARY__NODE_BINARY ?? process.execPath;
// MSYS tar treats drive letters in absolute archive paths as remote hosts.
export const tar =
  process.platform === "win32" ? join(process.env.SystemRoot ?? "C:/Windows", "System32/tar.exe") : "tar";
// Use the npm CLI bundled with Node, bypassing the Windows npm.cmd wrapper.
export const npm = join(
  dirname(node),
  process.platform === "win32" ? "." : "../lib",
  "node_modules/npm/bin/npm-cli.js",
);
export const root = fileURLToPath(new URL("../../", import.meta.url));
export const compiler = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
export const bundleCli = fileURLToPath(
  new URL("../../packages/go-content-mapper/dist/cli/bundle.js", import.meta.url),
);

export function runNode(
  args: string[],
  {
    cwd = root,
    env = process.env,
    timeout = 120_000,
  }: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
) {
  const result = spawnSync(node, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  return result;
}
