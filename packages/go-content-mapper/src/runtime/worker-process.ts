import { resolveTimeouts, type TimeoutDefaults } from "../settings.js";
import type { Writable } from "node:stream";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdtemp, rm, rmdir } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openClient, type NativeClient } from "../platform/binding.js";
import { nativeDirectory, workerEnvironment } from "../platform/platform.js";

export type WorkerClient = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;
export type ClientFactory = (client: NativeClient) => WorkerClient;

export interface WorkerSession {
  pid?: number;
  signal: AbortSignal;
  send: WorkerClient;
  stop(): Promise<void>;
  startupMs: number;
  callTimeoutMs: number;
}

function monitor(
  child: ChildProcessByStdio<Writable, null, null>,
  controller: AbortController,
  onExit: () => void,
  shutdownMs: number,
) {
  child.stdin.on("error", () => {});
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  const closed = new Promise<void>((done) => {
    child.once("close", (code, signal) => {
      failure ??= new Error("Go worker stopped (" + (signal ?? code) + ")");
      controller.abort(failure);
      onExit();
      done();
    });
  });
  const shutdown = async () => {
    child.ref();
    child.stdin.end();
    // Go package init can block before the stdin watcher starts and ignore SIGTERM.
    const terminate = setTimeout(() => child.kill("SIGTERM"), Math.max(1, Math.floor(shutdownMs / 2)));
    const force = setTimeout(() => child.kill("SIGKILL"), shutdownMs);

    try {
      await closed;
    } finally {
      clearTimeout(terminate);
      clearTimeout(force);
    }
  };
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= shutdown());

  function checkFailure() {
    if (failure) {
      throw failure;
    }
  }

  return { stop, checkFailure };
}

async function waitForReady(
  ready: string,
  started: number,
  checkFailure: () => void,
  startupTimeoutMs: number,
) {
  while (true) {
    checkFailure();
    try {
      await access(ready);
      if (performance.now() - started >= startupTimeoutMs) {
        throw new Error("Go worker startup timed out");
      }
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }

    const remaining = startupTimeoutMs - (performance.now() - started);
    if (remaining <= 0) {
      throw new Error("Go worker startup timed out");
    }

    await delay(Math.min(5, remaining));
  }
}

export async function startWorker(
  binary: string,
  createClient: ClientFactory,
  onExit: () => void,
  native = nativeDirectory(),
  defaults?: TimeoutDefaults,
): Promise<WorkerSession> {
  const timeouts = resolveTimeouts(defaults);
  const service = "gomapper-" + randomBytes(24).toString("hex");
  const controller = new AbortController();
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-session-"));
  const ready = join(directory, "ready");

  const removeReadiness = async () => {
    await rm(ready, { force: true });
    await rmdir(directory);
  };

  let processMonitor: ReturnType<typeof monitor> | undefined;
  let cleanupStarted = false;

  try {
    const started = performance.now();
    const child = spawn(binary, [], {
      cwd: process.cwd(),
      windowsHide: true,
      env: { ...workerEnvironment(native), GO_MAPPER_READY: ready, GO_MAPPER_SHM_NAME: service },
      stdio: ["pipe", "inherit", "inherit"],
    });
    processMonitor = monitor(child, controller, onExit, timeouts.shutdown);
    const { stop, checkFailure } = processMonitor;

    await waitForReady(ready, started, checkFailure, timeouts.startup);
    checkFailure();
    const startupMs = performance.now() - started;
    const client = openClient(native, service);
    controller.signal.addEventListener("abort", () => client.close(), { once: true });
    const send = createClient(client);
    // Keep ownership until cleanup succeeds so a rejected startup cannot orphan the child.
    cleanupStarted = true;
    await removeReadiness();
    checkFailure();
    child.unref();
    if (child.stdin instanceof Socket) {
      child.stdin.unref();
    }

    return { pid: child.pid, signal: controller.signal, send, stop, startupMs, callTimeoutMs: timeouts.call };
  } catch (error) {
    await processMonitor?.stop();
    if (!cleanupStarted) {
      await removeReadiness().catch((cleanupError) => process.emitWarning(cleanupError));
    }

    throw error;
  }
}

export async function invokeWorker(
  session: WorkerSession,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  // AbortSignal.timeout() leaves a timer per completed RPC until its deadline.
  const deadline = new AbortController();
  const signal = AbortSignal.any([session.signal, deadline.signal]);
  const timer = setTimeout(() => {
    deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  }, session.callTimeoutMs).unref();

  try {
    return await session.send(name, args, signal);
  } catch (error) {
    signal.throwIfAborted();
    // A failed event listener can close an idle client before its next call.
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "GM_DISCONNECTED" || error.code === "GM_CLOSED")
    ) {
      await session.stop();
    }

    throw session.signal.aborted ? session.signal.reason : error;
  } finally {
    clearTimeout(timer);
  }
}
