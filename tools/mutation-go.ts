import { spawnSync } from "node:child_process";
import { workerBuildFlags } from "../packages/go-content-mapper/dist/compiler/worker-build.js";
import { goEnvironment } from "../packages/go-content-mapper/dist/compiler/workspace.js";

const gremlins = "github.com/go-gremlins/gremlins/cmd/gremlins@v0.9.1";
const args = process.argv.slice(2);
if (args.length === 0) {
  args.push("./internal");
}

// Gremlins needs the checkout's Go tests and the same cgo flags as a built worker.
const result = spawnSync("go", ["run", gremlins, "unleash", ...args], {
  cwd: process.env.BUILD_WORKSPACE_DIRECTORY,
  env: { ...goEnvironment(), ...workerBuildFlags() },
  stdio: "inherit",
});
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
