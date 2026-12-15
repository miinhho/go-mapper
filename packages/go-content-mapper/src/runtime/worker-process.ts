import { resolveTimeouts, type TimeoutDefaults } from "../settings.js";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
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

// internal/ipc.FinishStartup writes at most one byte before the native handshake.
function startupFailure(status: string) {
  switch (status) {
    case "B":
      return Object.assign(new Error("Cannot prepare Go bindings. Rebuild the worker assets."), {
        code: "GM_BINDINGS",
        stage: "bindings",
      });
    case "I":
      return Object.assign(
        new Error("Cannot open the Go IPC service. Check the worker service name and permissions."),
        {
          code: "GM_IPC_OPEN",
          stage: "ipc.open",
        },
      );
    case "M":
      return Object.assign(new Error("Insufficient shared memory for Go IPC. Check /dev/shm capacity."), {
        code: "GM_SHM_FULL",
        stage: "ipc.open",
      });
  }
}

function monitor(child: ChildProcess, controller: AbortController, onExit: () => void, shutdownMs: number) {
  child.stdin?.on("error", () => {});
  let failure: Error | undefined;
  const status = child.stdio[3];
  status?.once("data", (data: Buffer) => {
    failure ??= startupFailure(data.toString());
    if (failure) {
      controller.abort(failure);
    }
  });
  // A broken diagnostic pipe still leaves the child exit code or signal.
  status?.on("error", () => {});
  child.once("error", (error) => {
    failure ??= error;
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
    status?.destroy();
    child.stdin?.end();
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
  return () => (stopping ??= shutdown());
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
  closing?.throwIfAborted();
  const started = performance.now();
  const client = openClient(native, service);
  signal.addEventListener("abort", () => client.close(), { once: true });
  const cancel = () => controller.abort(closing?.reason);
  closing?.addEventListener("abort", cancel, { once: true });
  const timeout = () => controller.abort(new Error("Go worker startup timed out"));
  const remaining = timeouts.startup - (performance.now() - started);
  const timer = setTimeout(timeout, Math.max(1, Math.ceil(remaining)));
  let stop: WorkerSession["stop"] | undefined;
  let published = false;
  try {
    closing?.throwIfAborted();
    if (remaining <= 0) {
      throw new Error("Go worker startup timed out");
    }
    const child = spawn(binary, [], {
      cwd: process.cwd(),
      windowsHide: true,
      env: { ...process.env, GO_MAPPER_SHM_NAME: service },
      stdio: ["pipe", "inherit", "inherit", "pipe"],
    });
    stop = monitor(
      child,
      controller,
      () => {
        // Failed launches stay shared until their cleanup has settled.
        if (published) {
          onExit();
        }
      },
      timeouts.shutdown,
    );

    await client.connect();
    child.stdio[3]?.destroy();
    signal.throwIfAborted();
    const send = createClient(client);
    const startupMs = performance.now() - started;
    if (startupMs >= timeouts.startup) {
      timeout();
    }
    signal.throwIfAborted();
    child.unref();
    if (child.stdin instanceof Socket) {
      child.stdin.unref();
    }
    published = true;
    return { pid: child.pid, signal, send, stop, startupMs, callTimeoutMs: timeouts.call };
  } catch (error) {
    controller.abort(error);
    await stop?.().catch((cleanupError) => process.emitWarning(cleanupError));
    throw signal.reason;
  } finally {
    clearTimeout(timer);
    closing?.removeEventListener("abort", cancel);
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
