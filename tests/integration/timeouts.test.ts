import { rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { runNode } from "../support/process.js";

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
    `import { PID, Slow } from "./timer/timer.go";

const pid = await PID();
let result: number | string;
try {
  result = await Slow();
} catch (error) {
  if (!(error instanceof Error)) {
    throw error;
  }
  result = error.name;
}
console.log(result, pid === await PID());
`,
  );

  function check(entry: string, hook: string, env: NodeJS.ProcessEnv) {
    delete env.GO_MAPPER_CALL_TIMEOUT_MS;
    const args = ["--import", hook, entry];
    const timedOut = runNode(args, { cwd: directory, env });
    expect(timedOut.status, timedOut.stderr).toBe(0);
    expect(timedOut.stdout.trim()).toBe("TimeoutError true");

    const completed = runNode(args, {
      cwd: directory,
      env: { ...env, GO_MAPPER_CALL_TIMEOUT_MS: "5000" },
    });
    expect(completed.status, completed.stderr).toBe(0);
    expect(completed.stdout.trim()).toBe("42 true");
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
