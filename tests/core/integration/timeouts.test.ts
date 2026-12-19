import { rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";
import { runNode } from "../../support/process.js";

test("development and deployed workers honor project call deadlines and runtime overrides", async () => {
  const { directory, put, read, tsc, build } = await consumer();
  const manifest = await read("package.json");
  await put(
    "package.json",
    JSON.stringify({
      ...JSON.parse(manifest),
      "go-content-mapper": { timeout: { call: 350 } },
    }),
  );
  await put(
    "src/timer/timer.go",
    `package timer

import (
  "context"
  "os"
  "time"
)

func PID() int32 { return int32(os.Getpid()) }

func Block(ctx context.Context) {
  select {
  case <-ctx.Done():
  case <-time.After(8 * time.Second):
  }
}

func Slow(ctx context.Context) (int32, error) {
  select {
  case <-time.After(time.Second):
    return 42, nil
  case <-ctx.Done():
    return 0, ctx.Err()
  }
}
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Block, PID, Slow } from "./timer/timer.go";

if (process.argv[2] === "project") {
  await assert.rejects(Slow(), { name: "TimeoutError" }, "Slow should hit the project deadline");
} else {
  // Check worker reuse with the override so PID replies have time to arrive under load.
  const pid = await PID();
  const [result] = await Promise.all([
    Slow(),
    assert.rejects(Block(), { name: "TimeoutError" }, "blocked call should hit the override deadline"),
  ]);
  assert.equal(result, 42, "Slow should complete with the environment override");
  assert.equal(await PID(), pid, "worker PID after the timeout");
}
console.log("verified");
`,
  );

  function check(entry: string, hook: string, env: NodeJS.ProcessEnv) {
    delete env.GO_MAPPER_CALL_TIMEOUT_MS;
    const args = ["--import", hook, entry];
    const timedOut = runNode([...args, "project"], { cwd: directory, env });
    expect(timedOut.status, entry + " project deadline:\n" + timedOut.stderr).toBe(0);
    expect(timedOut.stdout.trim(), entry + " project deadline").toBe("verified");

    const overridden = runNode([...args, "override"], {
      cwd: directory,
      env: { ...env, GO_MAPPER_CALL_TIMEOUT_MS: "5000" },
    });
    expect(overridden.status, entry + " environment override:\n" + overridden.stderr).toBe(0);
    expect(overridden.stdout.trim(), entry + " environment override").toBe("verified");
  }

  check("src/main.ts", "go-content-mapper/register", { ...process.env });
  tsc();
  build();

  // Only the build output carries the project deadline into deployment.
  await put("package.json", manifest);
  await rename(join(directory, "src"), join(directory, "saved-sources"));
  await rename(join(directory, "dist"), join(directory, "deploy"));
  check("deploy/main.js", "go-content-mapper/prebuilt", { ...process.env, PATH: "", NODE_OPTIONS: "" });
});
