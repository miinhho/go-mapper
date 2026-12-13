import type { Writable } from "node:stream";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { Agent } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { SharedOptions, prepareShared } from "./shared-session.js";

export type WorkerClient = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;
export type ClientFactory = (
  baseUrl: string,
  agent: Agent,
  authorization: string,
) => WorkerClient | Promise<WorkerClient>;

export interface WorkerSession {
  pid?: number;
  signal: AbortSignal;
  send: WorkerClient;
  stop(): Promise<void>;
  startupMs: number;
}

const startupTimeoutMs = 10_000;
const callTimeoutMs = 10_000;
const disconnectCodes = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE"]);

function disconnected(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ("code" in cause && typeof cause.code === "string" && disconnectCodes.has(cause.code)) {
      return true;
    }
  }

  return false;
}

function monitor(
  child: ChildProcessByStdio<Writable, null, null>,
  controller: AbortController,
  onExit: () => void,
  release: () => Promise<void>,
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
      void release()
        .catch((error) => process.emitWarning(error))
        .finally(done);
    });
  });
  const shutdown = async () => {
    child.ref();
    child.stdin.end();
    const watchdog = setTimeout(() => child.kill(), 2_000);

    try {
      await closed;
    } finally {
      clearTimeout(watchdog);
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

async function waitForAddress(ready: string, started: number, checkFailure: () => void) {
  while (true) {
    checkFailure();
    try {
      const address = readFileSync(ready, "utf8");
      if (address) {
        return address;
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }

    if (performance.now() - started > startupTimeoutMs) {
      throw new Error("Go worker startup timed out");
    }

    await delay(5);
  }
}

export async function startWorker(
  binary: string,
  createClient: ClientFactory,
  onExit: () => void,
  shared?: SharedOptions,
): Promise<WorkerSession> {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-session-"));
  const ready = join(directory, "ready");
  const token = randomBytes(24).toString("hex");
  const controller = new AbortController();
  const started = performance.now();
  let channel: Awaited<ReturnType<typeof prepareShared>> | undefined;
  let agent: Agent | undefined;
  let monitorState: ReturnType<typeof monitor> | undefined;
  let sharedDir: string | undefined;
  const removeReady = async () => {
    await rm(ready, { force: true });
    await rm(ready + ".tmp", { force: true });
    await rmdir(directory);
  };
  let removing = false;
  const release = async () => {
    agent?.destroy();
    channel?.dispose();
    if (sharedDir) {
      await rm(sharedDir, { recursive: true, force: true, maxRetries: 3 });
    }
  };

  try {
    if (shared) {
      const { prepareShared } = await import("./shared-session.js");
      sharedDir = await mkdtemp(join(tmpdir(), "gm-"));
      channel = await prepareShared(shared, sharedDir, token);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, GO_MAPPER_READY: ready, GO_MAPPER_TOKEN: token };
    delete env.GO_MAPPER_SHM_NAME;
    delete env.GO_MAPPER_SHM_LIB;
    delete env.GO_MAPPER_SHM_NOTIFY;
    delete env.GO_MAPPER_SHM_ADDON;
    Object.assign(env, channel?.env);
    const child = spawn(binary, [], {
      cwd: process.cwd(),
      windowsHide: true,
      env,
      stdio: ["pipe", "inherit", "inherit"],
    });
    monitorState = monitor(child, controller, onExit, release);
    const { stop, checkFailure } = monitorState;
    const address = await waitForAddress(ready, started, checkFailure);
    const startupMs = performance.now() - started;
    let send: WorkerClient;
    if (channel) {
      if (address !== "shm") {
        throw new Error("Go worker does not support shared messaging. Rebuild its executable.");
      }
      send = await channel.attach((error) => {
        onExit();
        controller.abort(error);
        void stop();
      });
    } else {
      agent = new Agent({ keepAlive: true });
      send = await createClient("http://" + address, agent, "Bearer " + token);
    }
    checkFailure();
    removing = true;
    await removeReady();
    checkFailure();
    child.unref();
    if (child.stdin instanceof Socket) {
      child.stdin.unref();
    }
    return { pid: child.pid, signal: controller.signal, send, stop, startupMs };
  } catch (error) {
    if (monitorState) {
      await monitorState.stop();
    } else {
      await release();
    }
    if (!removing) {
      await removeReady().catch((err) => process.emitWarning(err));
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
  }, callTimeoutMs).unref();

  try {
    return await session.send(name, args, signal);
  } catch (error) {
    // A deadline cancels this request only. Preserve the abort reason before classifying socket errors.
    signal.throwIfAborted();
    // Invalidate a broken socket before the next call can reuse it.
    if (disconnected(error)) {
      await session.stop();
    }

    throw session.signal.aborted ? session.signal.reason : error;
  } finally {
    clearTimeout(timer);
  }
}
