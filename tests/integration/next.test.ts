import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { glob, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { waitUntil } from "../support/go-project.js";
import { node, root, runNode } from "../support/process.js";

const goAssets = ".go-mapper/turbopack";
const runtimeEnv = { NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "" };

function get(url: string, options: RequestInit = {}) {
  return fetch(url, { signal: AbortSignal.timeout(15_000), ...options });
}

async function checkMarkers(directory: string) {
  for (const dist of [".next/static", ".next/standalone/.next/static"]) {
    const markers: string[] = [];
    for await (const marker of glob("**/*.gomarker", { cwd: join(directory, dist) })) {
      markers.push(marker);
    }
    expect(markers, dist).toEqual([]);
  }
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

async function app() {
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
  const fixture = join(root, "tests/fixtures/next");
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

async function assertAssets(directory: string, bindingsCount: number, workerCount: number) {
  const names = await readdir(join(directory, goAssets));
  const manifests = names.filter((name) => /^bindings-.*\.json$/.test(name));
  expect(manifests).toHaveLength(1);
  const bindings: Record<string, { file: string }> = JSON.parse(
    await readFile(join(directory, goAssets, manifests[0]), "utf8"),
  );
  const workers = new Set(Object.values(bindings).map(({ file }) => file));
  expect(Object.keys(bindings), JSON.stringify(bindings)).toHaveLength(bindingsCount);
  expect(workers.size, JSON.stringify(bindings)).toBe(workerCount);
  expect(names.sort()).toEqual([".go-mapper-build", manifests[0], "mapper.node", ...workers].sort());
}

async function checkCount(url: string, expected: number[]) {
  const response = await get(url + "/api/count");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(expected);
}

async function checkPrerenderAndAction(url: string) {
  const page = await get(url);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain("<p>Go prerender</p>");
  const action = html.match(/\bname="(\$ACTION_ID_[^"]+)"/)?.[1];
  if (!action) {
    throw new Error("Missing the rendered Server Action form field");
  }
  const form = new FormData();
  form.set(action, "");
  const saved = await get(url, { method: "POST", headers: { origin: url }, body: form });
  expect(saved.status).toBe(200);
  expect(saved.headers.get("set-cookie")).toContain("mapper=Go-prerender");
}

async function withoutGoSources(directory: string, check: () => Promise<void>) {
  const source = join(directory, "go");
  await rename(source, source + "-hidden");
  try {
    await check();
  } finally {
    await rename(source + "-hidden", source);
  }
}

test("Next.js deploys grouped Go bindings and drops an unused package on a warm build", async () => {
  const { directory, build, next, put, serve } = await app();
  const grouped = build();
  expect(grouped.status, grouped.stdout + grouped.stderr).toBe(0);
  await checkMarkers(directory);
  const deployment = await mkdtemp(join(tmpdir(), "next mapper deploy-"));
  onTestFinished(() => rm(deployment, { recursive: true, force: true, maxRetries: 4 }));
  const moved = join(deployment, "app");
  await rename(join(directory, ".next/standalone"), moved);
  await assertAssets(moved, 2, 1);
  const init = join(moved, "jobs-init.txt");
  await withoutGoSources(directory, () =>
    serve(moved, ["server.js"], { PATH: "", MAPPER_TEST_INIT: init }, async (url) => {
      await checkCount(url, [1, 2, 3]);
      expect(await readFile(init, "utf8")).toBe("initialized");
      await checkPrerenderAndAction(url);
    }),
  );

  await put(
    "app/api/count/route.ts",
    `import { Next as api } from "../../../go/api/api.go";
export async function GET() { return Response.json([await api(), await api()]); }`,
  );
  const standard = { MAPPER_TEST_STANDARD: "1" };
  const warm = build(standard);
  expect(warm.status, warm.stdout + warm.stderr).toBe(0);
  await assertAssets(directory, 1, 1);
  await checkMarkers(directory);
  const removed = join(directory, "removed-jobs-init.txt");
  await withoutGoSources(directory, () =>
    serve(
      directory,
      [next, "start", "--hostname", "127.0.0.1"],
      { ...standard, PATH: "", MAPPER_TEST_INIT: removed },
      async (url) => {
        await checkCount(url, [1, 2]);
        await expect(readFile(removed)).rejects.toMatchObject({ code: "ENOENT" });
      },
    ),
  );
}, 180_000);

test("Next.js retries a failed hook with isolated Go workers and cleans up the last import", async () => {
  const { directory, build, put, read, serve, isolateJobs } = await app();
  await isolateJobs();
  const failure = build({ MAPPER_TEST_FAIL_HOOK: "1" });
  expect(failure.status, failure.stdout + failure.stderr).toBe(1);
  expect(failure.stderr).toContain("Intentional consumer hook failure");
  expect(await read("hook-phase.txt")).toBe("phase-production-build");
  await checkMarkers(directory);

  const retry = build();
  expect(retry.status, retry.stdout + retry.stderr).toBe(0);
  const standalone = join(directory, ".next/standalone");
  await assertAssets(standalone, 2, 2);
  await checkMarkers(directory);
  await serve(standalone, ["server.js"], { PATH: "" }, (url) => checkCount(url, [1, 1, 2]));

  await put("app/api/count/route.ts", "export function GET() { return Response.json([]); }");
  await put("app/actions.ts", '"use server"; export async function save() {}');
  await put("app/page.tsx", "export default function Page() { return <p>No Go imports</p>; }");
  const noGo = build();
  expect(noGo.status, noGo.stdout + noGo.stderr).toBe(0);
  await expect(readdir(join(directory, goAssets))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readdir(join(standalone, goAssets))).rejects.toMatchObject({ code: "ENOENT" });
  await checkMarkers(directory);
  await serve(standalone, ["server.js"], { PATH: "" }, async (url) => {
    const page = await get(url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<p>No Go imports</p>");
  });
}, 180_000);

test("Next.js development reloads a changed Go function", async () => {
  const { directory, next, put, read, serve } = await app();
  await put(
    "app/api/count/route.ts",
    `import { Label } from "../../../go/api/api.go";
export async function GET() { return new Response(await Label()); }`,
  );
  await serve(directory, [next, "dev", "--hostname", "127.0.0.1"], {}, async (url) => {
    const getLabel = () => get(url + "/api/count");
    const initial = await getLabel();
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe("Go prerender");
    await put("go/api/api.go", (await read("go/api/api.go")).replace("Go prerender", "Go dev update"));
    await waitUntil(async () => {
      const updated = await getLabel();
      return updated.ok && (await updated.text()) === "Go dev update";
    }, "updated Next.js Go binding");
  });
});
