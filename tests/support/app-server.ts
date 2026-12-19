import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { waitUntil } from "./go-project.js";
import { node } from "./process.js";

export function get(url: string, options: RequestInit = {}) {
  return fetch(url, { signal: AbortSignal.timeout(15_000), ...options });
}

async function reservePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  const closed = once(listener, "close");
  listener.close();
  await closed;
  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a port for the app");
  }
  return address.port;
}

async function tryServe(
  directory: string,
  command: string[],
  readiness: string,
  env: NodeJS.ProcessEnv,
  check: (url: string) => Promise<void>,
) {
  const port = await reservePort();
  const url = `http://127.0.0.1:${port}`;
  const windows = process.platform === "win32";
  const server = spawn(node, command, {
    cwd: directory,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", HOSTNAME: "127.0.0.1", ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !windows,
    windowsHide: true,
  });
  const closed = once(server, "close");
  let launchError: Error | undefined;
  void closed.catch((error: Error) => {
    launchError = error;
  });
  let log = "";
  let started = false;
  server.stdout.on("data", (data) => {
    log += data;
  });
  server.stderr.on("data", (data) => {
    log += data;
  });
  try {
    await waitUntil(async () => {
      if (launchError || server.exitCode !== null || server.signalCode !== null) {
        throw new Error("App server exited before startup", { cause: launchError });
      }
      const ready = await get(url + "/ready.txt", { signal: AbortSignal.timeout(1_000) }).catch(
        () => undefined,
      );
      return ready?.ok === true && (await ready.text()) === readiness;
    }, "HTTP readiness");
    started = true;
    await check(url);
  } catch (error) {
    if (!started && log.includes("EADDRINUSE")) {
      return false;
    }
    throw new Error(log, { cause: error });
  } finally {
    const pid = server.pid;
    if (windows && pid && server.exitCode === null) {
      // A framework CLI can start a separate development process on Windows.
      await new Promise<void>((done) => {
        execFile("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => done());
      });
    } else {
      server.kill();
    }
    const force = setTimeout(() => {
      if (pid && !windows) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The process group may have exited before the timeout fired.
        }
      } else {
        server.kill("SIGKILL");
      }
    }, 5_000);
    try {
      await closed.catch(() => {});
    } finally {
      clearTimeout(force);
    }
  }
  return true;
}

export function appServer(ready: string, defaults: NodeJS.ProcessEnv) {
  return async function serve(
    directory: string,
    command: string[],
    env: NodeJS.ProcessEnv,
    check: (url: string) => Promise<void>,
  ) {
    // Another test can claim the port between the probe and the server binding it.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await tryServe(directory, command, ready, { ...defaults, ...env }, check)) {
        return;
      }
    }
    throw new Error("Could not bind a free port after three attempts");
  };
}
