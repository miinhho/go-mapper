import { join } from "node:path";
import { assert, expect, onTestFinished, test, vi } from "vitest";
import { bind, closeWorkers } from "../../../packages/go-content-mapper/dist/adapters/node/binding.js";
import { analyzeRevision } from "../../../packages/go-content-mapper/dist/compiler/analyze.js";
import { buildWorker } from "../../../packages/go-content-mapper/dist/compiler/worker-build.js";
import { invokeWorker } from "../../../packages/go-content-mapper/dist/runtime/client.js";
import { createWorker } from "../../../packages/go-content-mapper/dist/runtime/worker-session.js";
import { goProject } from "../../support/go-project.js";

test("concurrent closes reap the child before the same binding starts a new worker", async () => {
  const { directory } = await goProject();
  const path = join(directory, "api.go");
  const { module, stamp } = analyzeRevision(path);
  const call = bind({ path, module, stamp });
  onTestFinished(closeWorkers);

  const first = await call("PID", []);
  assert(typeof first === "number" && first > 0);

  const closeAndCheckExit = async () => {
    await closeWorkers();
    expect(() => process.kill(first, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  };
  await Promise.all([closeAndCheckExit(), closeAndCheckExit()]);

  const next = await call("PID", []);
  expect(next).toBeGreaterThan(0);
  expect(next).not.toBe(first);
});

test("worker death rejects active and queued calls before a shared restart", async () => {
  const { directory, put } = await goProject();
  await put(
    "hold.go",
    `package fixture

func Hold(entered func()) { entered() }
`,
  );
  const revision = analyzeRevision(join(directory, "hold.go"));
  const artifact = await buildWorker(revision);
  onTestFinished(() => artifact.remove());

  vi.stubEnv("GO_MAPPER_CONCURRENCY", "2");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const worker = createWorker(() => artifact.binary, revision.module);
  onTestFinished(() => worker.stop());
  const session = await worker.start();
  const pid = session.pid;
  assert(pid && pid > 0);

  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  const hold = () => {
    const entered = Promise.withResolvers<void>();
    const pending = worker.call("Hold", [
      () => {
        entered.resolve();
        return release.promise;
      },
    ]);
    return { entered: entered.promise, pending };
  };

  const first = hold();
  const second = hold();
  await Promise.race([Promise.all([first.entered, second.entered]), first.pending, second.pending]);

  // Both Go calls are awaiting callbacks. Submit directly to the ready session
  // so the third call reaches the native queue before we kill the child.
  const queued = invokeWorker(session, "PID", {});
  const outcomes = Promise.allSettled([first.pending, second.pending, queued]);
  process.kill(pid, "SIGKILL");

  const results = await outcomes;
  expect(session.signal.reason).toBeInstanceOf(Error);
  expect(session.signal.reason.message).toMatch(/^Go worker stopped/);
  for (const result of results) {
    expect(result).toEqual({ status: "rejected", reason: session.signal.reason });
  }

  const [next, shared] = await Promise.all([worker.call("PID", []), worker.call("PID", [])]);
  expect(next).toBeGreaterThan(0);
  expect(next).not.toBe(pid);
  expect(shared).toBe(next);
});
