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
  agent: Agent,
  onExit: () => void,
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
      agent.destroy();
      onExit();
      done();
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
): Promise<WorkerSession> {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-session-"));
  const ready = join(directory, "ready");
  const token = randomBytes(24).toString("hex");
  const agent = new Agent({ keepAlive: true });
  const controller = new AbortController();
  const started = performance.now();
  const child = spawn(binary, [], {
    cwd: process.cwd(),
    windowsHide: true,
    env: { ...process.env, GO_MAPPER_READY: ready, GO_MAPPER_TOKEN: token },
    stdio: ["pipe", "inherit", "inherit"],
  });
  const { stop, checkFailure } = monitor(child, controller, agent, onExit);

  const removeReadiness = async () => {
    await rm(ready, { force: true });
    await rm(ready + ".tmp", { force: true });
    await rmdir(directory);
  };

  let cleanupStarted = false;

  try {
    const address = await waitForAddress(ready, started, checkFailure);
    const startupMs = performance.now() - started;
    const baseUrl = "http://" + address;
    const authorization = "Bearer " + token;
    const send = await createClient(baseUrl, agent, authorization);
    checkFailure();
    // Keep ownership until cleanup succeeds so a rejected startup cannot orphan the child.
    cleanupStarted = true;
    await removeReadiness();
    checkFailure();
    child.unref();
    if (child.stdin instanceof Socket) {
      child.stdin.unref();
    }

    return { pid: child.pid, signal: controller.signal, send, stop, startupMs };
  } catch (error) {
    await stop();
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
