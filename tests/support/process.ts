import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  const result = spawnSync(process.execPath, args, {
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
