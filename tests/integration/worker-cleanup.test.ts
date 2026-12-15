import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../packages/go-content-mapper/dist/compiler/worker-build.js";
import { startWorker } from "../../packages/go-content-mapper/dist/runtime/worker-process.js";
import { createWorker } from "../../packages/go-content-mapper/dist/runtime/worker-session.js";
import { goProject, waitUntil } from "../support/go-project.js";
import { runNode } from "../support/process.js";

async function trackedWorker(block = false) {
  const { directory, put } = await goProject();
  const path = join(directory, "pid");
  await put(
    "record.go",
    `package fixture

import (
  "fmt"
  "os"
  "time"
)

func init() {
  if err := os.WriteFile(${JSON.stringify(path)}, []byte(fmt.Sprint(os.Getpid())), 0600); err != nil { panic(err) }
  time.Sleep(${block ? 20 : 0} * time.Second)
}
`,
  );
  await put("pid", "");
  const revision = analyzeRevision(join(directory, "api.go"));
  const artifact = await buildWorker(revision);
  return { artifact, revision, path };
}

test("only a successful startup reports process exit to the session owner", async () => {
  const { artifact, path } = await trackedWorker();
  try {
    const failure = new Error("client setup failed");
    const onExit = vi.fn<() => void>();
    const opening = startWorker(
      artifact.binary,
      () => {
        throw failure;
      },
      onExit,
    );
    await expect(opening).rejects.toBe(failure);
    expect(onExit).not.toHaveBeenCalled();
    const pid = Number(await readFile(path, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));

    const session = await startWorker(artifact.binary, () => async () => undefined, onExit);
    await Promise.all([session.stop(), session.stop()]);
    expect(onExit).toHaveBeenCalledOnce();
  } finally {
    await artifact.remove();
  }
});

test("closing during init cancels all first calls and reaps the child", async () => {
  const { artifact, revision, path } = await trackedWorker(true);
  const worker = createWorker(() => artifact.binary, revision.module, undefined, {
    startup: 30000,
    shutdown: 500,
  });
  try {
    const calls = Promise.allSettled(Array.from({ length: 32 }, () => worker.call("PID", [])));
    await waitUntil(async () => Number(await readFile(path, "utf8")) > 0, "blocked initializer");
    const stopped = worker.stop();
    expect(worker.stop()).toBe(stopped);
    await stopped;
    const pid = Number(await readFile(path, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    for (const result of await calls) {
      expect(result).toMatchObject({ status: "rejected", reason: { message: "Go worker has been closed" } });
    }
  } finally {
    await worker.stop();
    await artifact.remove();
  }
});

test("startup timeout reaps a worker blocked in init despite ignored SIGTERM", async () => {
  const { directory, put } = await goProject();
  await put(
    "blocked.go",
    `package fixture

import (
  "fmt"
  "os"
  "os/signal"
  "syscall"
  "time"
)

func init() {
  if os.Getenv("TEST_BLOCK_INIT") == "" { return }
  signal.Ignore(syscall.SIGTERM)
  info := fmt.Sprint(os.Getpid())
  if err := os.WriteFile("blocked", []byte(info), 0600); err != nil { panic(err) }
  // Stop even if the parent's watchdog regresses.
  time.Sleep(20 * time.Second)
  if err := os.WriteFile("blocked", []byte("watchdog missed"), 0600); err != nil { panic(err) }
  os.Exit(77)
}
`,
  );
  await put("blocked", "");
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PID } from "./api.go";

process.env.TEST_BLOCK_INIT = "1";
process.env.GO_MAPPER_STARTUP_TIMEOUT_MS = "2000";
process.env.GO_MAPPER_SHUTDOWN_TIMEOUT_MS = "500";
await assert.rejects(PID(), /Go worker startup timed out/);
const pid = readFileSync("blocked", "utf8");
assert.ok(Number(pid) > 0, pid);
assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
delete process.env.TEST_BLOCK_INIT;
assert.notEqual(await PID(), Number(pid));
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("concurrent callers share early exit and retry with one fresh worker", async () => {
  const { directory, put } = await goProject();
  await put(
    "api.go",
    `package fixture

import (
  "fmt"
  "os"
)

func init() {
  log, err := os.OpenFile("starts", os.O_APPEND|os.O_WRONLY, 0600)
  if err != nil { panic(err) }
  fmt.Fprintln(log, os.Getpid(), os.Getenv("GO_MAPPER_SHM_NAME"))
  log.Close()
  if os.Getenv("TEST_EARLY_EXIT") != "" { os.Exit(17) }
}

func PID() int32 { return int32(os.Getpid()) }
`,
  );
  await put("starts", "");
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PID } from "./api.go";

const starts = () => readFileSync("starts", "utf8").trim().split(/\\r?\\n/).map(line => line.split(" "));
process.env.TEST_EARLY_EXIT = "1";
await Promise.all(Array.from({ length: 32 }, () => assert.rejects(PID(), /Go worker stopped \\(17\\)/)));
const [[pid, service]] = starts();
assert.throws(() => process.kill(Number(pid), 0), { code: "ESRCH" });
delete process.env.TEST_EARLY_EXIT;
const pids = await Promise.all(Array.from({ length: 32 }, () => PID()));
assert.equal(new Set(pids).size, 1);
assert.equal(starts().length, 2);
assert.notEqual(starts()[1][1], service);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
