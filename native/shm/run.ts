import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

process.env.GO_MAPPER_SHM_ADDON = resolve(".go-mapper/native/shm.node");
const suite = process.argv[2];
const targets: Record<string, string[]> = {
  test: ["node_modules/vitest/vitest.mjs", "run", "tests/integration"],
  stress: ["--expose-gc", "stress/run.ts"],
};
if (!Object.hasOwn(targets, suite)) {
  throw new Error("Expected test or stress");
}
const result = spawnSync(process.execPath, targets[suite], { stdio: "inherit" });
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
