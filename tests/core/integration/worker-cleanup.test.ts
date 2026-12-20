import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { analyzeRevision } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../../packages/go-content-mapper/dist/compiler/worker-build.js";
import * as control from "../../../packages/go-content-mapper/dist/runtime/worker-control.js";
import { workerProtocol } from "../../../packages/go-content-mapper/dist/contract.js";
import { bindBundled } from "../../../packages/go-content-mapper/dist/runtime/prebuilt.js";
import * as assets from "../../../packages/go-content-mapper/dist/runtime/worker-assets.js";
import * as sessions from "../../../packages/go-content-mapper/dist/runtime/worker-session.js";
import { startWorker } from "../../../packages/go-content-mapper/dist/runtime/worker-process.js";
import { goProject, waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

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

test("bundled module URLs resolving to one executable reuse its running worker", async () => {
  const { artifact, revision, path } = await trackedWorker();
  using resolve = vi.spyOn(assets, "bundledAssets").mockReturnValue(assets.workerAssets(artifact.binary));
  using groups = vi.spyOn(sessions, "createWorkerGroup");
  try {
    const module = { ...revision.module, protocol: workerProtocol } as const;
    const bind = (file: string) => bindBundled(pathToFileURL(join(path, file)), module, 0, {});
    const first = await bind("one")("PID", []);
    expect(first).toBeGreaterThan(0);
    expect(first).toBe(Number(await readFile(path, "utf8")));
    expect(await bind("two")("PID", [])).toBe(first);
    expect(resolve).toHaveBeenCalledTimes(2);
  } finally {
    await Promise.all(groups.mock.results.map(({ value }) => value.stop()));
    await artifact.remove();
  }
});

describe("startup and cleanup", () => {
  test("only a successful startup reports process exit to the session owner", async () => {
    const { artifact, path } = await trackedWorker();
    try {
      const failure = new Error("client setup failed");
      const onExit = vi.fn<() => void>();
      const opening = startWorker(
        assets.workerAssets(artifact.binary),
        () => {
          throw failure;
        },
        onExit,
      );
      await expect(opening).rejects.toBe(failure);
      expect(onExit).not.toHaveBeenCalled();
      const pid = Number(await readFile(path, "utf8"));
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));

      const session = await startWorker(
        assets.workerAssets(artifact.binary),
        () => async () => undefined,
        onExit,
      );
      await Promise.all([session.stop(), session.stop()]);
      expect(onExit).toHaveBeenCalledOnce();
    } finally {
      await artifact.remove();
    }
  });

  test("closing during init cancels all first calls and reaps the child", async () => {
    const { artifact, revision, path } = await trackedWorker(true);
    const worker = sessions.createWorker(() => artifact.binary, revision.module, undefined, {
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
        expect(result).toMatchObject({
          status: "rejected",
          reason: { message: "Go worker has been closed" },
        });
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

  test.each([
    { code: "GM_BINDINGS", stage: "bindings", message: /rebuild/i },
    { code: "GM_IPC_OPEN", stage: "ipc.open", message: /shared memory permissions/i },
    { code: "GM_SHM_FULL", stage: "ipc.open", message: /shared memory.*capacity/i },
  ])(
    "concurrent callers share $code during startup and retry after cleanup",
    async ({ code, stage, message }) => {
      const { directory } = await goProject();
      const revision = analyzeRevision(join(directory, "api.go"));
      const artifact = await buildWorker(revision);
      onTestFinished(() => artifact.remove());

      const worker = sessions.createWorker(() => artifact.binary, revision.module);
      onTestFinished(() => worker.stop());

      const open = control.openControl;
      using channel = vi
        .spyOn(control, "openControl")
        .mockImplementationOnce((child, service, concurrency, controller) => {
          if (code === "GM_IPC_OPEN") {
            // Corrupt only the child's copy after Node has opened a valid service.
            return open(child, "\0" + service.slice(1), concurrency, controller);
          }

          // Exercise startup status handling without corrupting packaged code or filling /dev/shm.
          const pipe = open(child, service, concurrency, controller);
          pipe?.emit("data", Buffer.of(code === "GM_BINDINGS" ? 1 : 3));
          return pipe;
        });

      const calls = () => [worker.call("PID", []), worker.call("PID", [])];
      const results = await Promise.allSettled(calls());
      const failures = results.filter((result) => result.status === "rejected");
      expect(failures).toHaveLength(2);
      expect(failures[0].reason).toBe(failures[1].reason);
      expect(failures[0].reason).toMatchObject({
        code,
        stage,
        message: expect.stringMatching(message),
      });

      const [child, service] = channel.mock.calls[0];
      const pid = Number(child.pid);
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));

      const [first, second] = await Promise.all(calls());
      expect(first).toBe(second);
      expect(channel).toHaveBeenCalledTimes(2);
      expect(channel.mock.calls[1][1]).not.toBe(service);
    },
  );
});

test("Go initializers see stdin EOF and no mapper arguments or environment overrides", async () => {
  const { directory, put } = await goProject();
  await put(
    "streams.go",
    `package fixture

import (
  "fmt"
  "io"
  "os"
)

func init() {
  if os.Getenv("GO_MAPPER_SHM_NAME") != "user value" { panic("environment overwritten") }
  if len(os.Args) != 1 { panic("unexpected worker arguments") }
  if _, err := os.Stdin.Read(make([]byte, 1)); err != io.EOF { panic("expected EOF") }
  fmt.Println("initializer stdout")
  fmt.Fprintln(os.Stderr, "GM_SHM_FULL from user code")
}
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID } from "./api.go";

process.env.GO_MAPPER_SHM_NAME = "user value";
assert.ok(await PID() > 0);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("initializer stdout");
  expect(result.stderr).toContain("GM_SHM_FULL from user code");
});

test("concurrent callers share early exit and retry with one fresh worker", async () => {
  const { directory, put } = await goProject();
  await put(
    "api.go",
    `package fixture

import (
  "fmt"
  "os"
  "os/exec"
  "runtime"
)

func init() {
  log, err := os.OpenFile("starts", os.O_APPEND|os.O_WRONLY, 0600)
  if err != nil { panic(err) }
  fmt.Fprintln(log, os.Getpid())
  log.Close()
  if os.Getenv("TEST_EARLY_EXIT") != "" {
    if runtime.GOOS == "linux" {
      // A subprocess must not hold the startup pipe open after this worker exits.
      if err := exec.Command("sh", "-c", "test ! -e /proc/self/fd/3").Run(); err != nil { panic(err) }
    }
    os.Exit(17)
  }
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

const starts = () => readFileSync("starts", "utf8").trim().split(/\\r?\\n/).map(Number);
process.env.TEST_EARLY_EXIT = "1";
await Promise.all(Array.from({ length: 32 }, () => assert.rejects(PID(), /Go worker stopped \\(17\\)/)));
const [pid] = starts();
assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
delete process.env.TEST_EARLY_EXIT;
const pids = await Promise.all(Array.from({ length: 32 }, () => PID()));
assert.equal(new Set(pids).size, 1);
assert.equal(starts().length, 2);
assert.equal(starts()[1], pids[0]);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
