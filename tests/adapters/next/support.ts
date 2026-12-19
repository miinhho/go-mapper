import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { glob, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { consumer } from "../../support/consumer.js";
import { waitUntil } from "../../support/go-project.js";
import { node, root, runNode } from "../../support/process.js";

const runtimeEnv = { NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "" };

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
    throw new Error("Could not reserve a port for Next.js");
  }
  return address.port;
}

async function withNextServer(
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
    env: { ...process.env, ...runtimeEnv, PORT: String(port), HOSTNAME: "127.0.0.1", ...env },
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
        throw new Error("Next.js server exited before startup", { cause: launchError });
      }
      const ready = await get(url + "/ready.txt", { signal: AbortSignal.timeout(1_000) }).catch(
        () => undefined,
      );
      return ready?.ok === true && (await ready.text()) === readiness;
    }, "Next.js HTTP readiness");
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
      // The Next CLI can start a separate development process on Windows.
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

export async function app() {
  const project = await consumer();
  const { directory, npm, put, read, run } = project;
  const { dependencies, devDependencies } = JSON.parse(
    await readFile(join(root, "examples/nextjs/package.json"), "utf8"),
  );
  const versions = { ...dependencies, ...devDependencies };
  run([
    npm,
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
    ...["next", "react", "react-dom", "@types/react", "@types/react-dom"].map(
      (name) => `${name}@${versions[name]}`,
    ),
  ]);
  const fixture = join(root, "tests/adapters/next/fixtures");
  for await (const file of glob("**/*.*", { cwd: fixture })) {
    await put(file.replace(/\.fixture$/, ""), await readFile(join(fixture, file), "utf8"));
  }
  const ready = basename(directory);
  await put("public/ready.txt", ready);
  const require = createRequire(join(directory, "package.json"));
  const manifest = require.resolve("next/package.json");
  const next = join(dirname(manifest), require(manifest).bin.next);
  const cli = join(directory, "node_modules/go-content-mapper/dist/cli/index.js");
  return {
    ...project,
    build(env: NodeJS.ProcessEnv = {}) {
      return runNode([cli, "next", "build"], {
        cwd: directory,
        env: { ...process.env, ...runtimeEnv, ...env },
      });
    },
    async serve(
      directory: string,
      command: string[],
      env: NodeJS.ProcessEnv,
      check: (url: string) => Promise<void>,
    ) {
      // Another test can claim the port between the probe and Next binding it.
      for (let attempt = 0; attempt < 3; attempt++) {
        if (await withNextServer(directory, command, ready, env, check)) {
          return;
        }
      }
      throw new Error("Next.js could not bind a free port after three attempts");
    },
    next,
    async isolateJobs() {
      const pkg = JSON.parse(await read("package.json"));
      pkg["go-content-mapper"] = { isolate: ["./go/jobs"] };
      await put("package.json", JSON.stringify(pkg));
    },
  };
}
