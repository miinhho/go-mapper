import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

export function npm(cwd: string, args: string[]) {
  // Use the same npm CLI as the calling script. Direct Windows invocations
  // cannot run npm.cmd via execFileSync, so use Node's bundled CLI instead.
  const cli =
    process.env.npm_execpath ??
    (process.platform === "win32"
      ? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
      : undefined);

  execFileSync(cli ? process.execPath : "npm", cli ? [cli, ...args] : args, {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });
}
