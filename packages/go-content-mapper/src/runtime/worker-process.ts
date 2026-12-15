import { resolveTimeouts, type TimeoutDefaults } from "../settings.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { addAbortListener } from "node:events";
import { Socket } from "node:net";
import { openClient, type NativeClient } from "../platform/binding.js";
import { nativeDirectory } from "../platform/platform.js";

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

function spawnWorker(binary: string, service: string, controller: AbortController, shutdownMs: number) {
  const child = spawn(binary, [], {
    cwd: process.cwd(),
    windowsHide: true,
    env: { ...process.env, GO_MAPPER_SHM_NAME: service },
    stdio: ["pipe", "inherit", "inherit"],
  });
  // The child can exit before stdin closes. Report its exit status instead of a pipe error.
  child.stdin.on("error", () => {});
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  const closed = new Promise<void>((done) => {
    child.once("close", (code, signal) => {
      failure ??= new Error("Go worker stopped (" + (signal ?? code) + ")");
      controller.abort(failure);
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
  return { child, stop: () => (stopping ??= shutdown()) };
}

function watchStartup(controller: AbortController, timeoutMs: number, closing?: AbortSignal) {
  closing?.throwIfAborted();
  const started = performance.now();
  const cancel = () => controller.abort(closing?.reason);
  closing?.addEventListener("abort", cancel, { once: true });
  const timeout = () => controller.abort(new Error("Go worker startup timed out"));
  const timer = setTimeout(timeout, timeoutMs);

  return {
    // Synchronous client setup can exhaust the budget before the timer runs.
    check() {
      const elapsed = performance.now() - started;
      if (elapsed >= timeoutMs) {
        timeout();
      }
      controller.signal.throwIfAborted();
      return elapsed;
    },
    dispose() {
      clearTimeout(timer);
      closing?.removeEventListener("abort", cancel);
    },
  };
}

export async function startWorker(
  binary: string,
  createClient: ClientFactory,
  onExit: () => void,
  native = nativeDirectory(),
  defaults?: TimeoutDefaults,
  closing?: AbortSignal,
): Promise<WorkerSession> {
  const timeouts = resolveTimeouts(defaults);
  const service = "gomapper-" + randomBytes(24).toString("hex");
  const controller = new AbortController();
  const { signal } = controller;
  const startup = watchStartup(controller, timeouts.startup, closing);
  let worker: ReturnType<typeof spawnWorker> | undefined;
  try {
    const client = openClient(native, service);
    // Opening the addon can run a module hook that already closed the group.
    addAbortListener(signal, () => client.close());
    startup.check();
    worker = spawnWorker(binary, service, controller, timeouts.shutdown);
    await client.connect();
    startup.check();
    const send = createClient(client);
    const startupMs = startup.check();

    const { child, stop } = worker;
    child.unref();
    if (child.stdin instanceof Socket) {
      child.stdin.unref();
    }
    // Failed launches stay shared until cleanup finishes and startWorker rejects.
    child.once("close", onExit);
    return { pid: child.pid, signal, send, stop, startupMs, callTimeoutMs: timeouts.call };
  } catch (error) {
    controller.abort(error);
    await worker?.stop().catch((cleanupError) => process.emitWarning(cleanupError));
    throw signal.reason;
  } finally {
    startup.dispose();
  }
}
