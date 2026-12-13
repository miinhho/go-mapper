#!/usr/bin/env node
// Vitest forwards compiler flags to the checker, but has no option for
// TypeScript's CLI-only permission to run the configured Content Mapper.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const result = spawnSync(
  process.execPath,
  [resolve("node_modules/typescript/bin/tsc"), "--runExternalCode", ...process.argv.slice(2)],
  { stdio: "inherit", windowsHide: true },
);
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
