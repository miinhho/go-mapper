import { spawn } from "node:child_process";
import { once } from "node:events";
import { glob, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { waitUntil } from "../support/go-project.js";
import { node, runNode } from "../support/process.js";

async function startStandalone(directory: string, check: (url: string, init: string) => Promise<void>) {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  const released = once(listener, "close");
  listener.close();
  await released;
  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a port for Next.js");
  }

  const init = join(directory, "jobs-init.txt");
  const server = spawn(node, ["server.js"], {
    cwd: directory,
    env: {
      ...process.env,
      PATH: "",
      NODE_OPTIONS: "",
      PORT: String(address.port),
      HOSTNAME: "127.0.0.1",
      MAPPER_TEST_INIT: init,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const closed = once(server, "close");
  let log = "";
  server.stdout.on("data", (data) => {
    log += data;
  });
  server.stderr.on("data", (data) => {
    log += data;
  });
  try {
    await waitUntil(() => {
      if (server.exitCode !== null || server.signalCode !== null) {
        throw new Error("Next.js standalone server exited before startup");
      }
      return log.includes("Ready in");
    }, "Next.js standalone startup");
    await check(`http://127.0.0.1:${address.port}`, init);
  } catch (error) {
    throw new Error(log, { cause: error });
  } finally {
    server.kill();
    await closed;
  }
}

test("an installed mapper builds and deploys the live Go imports in a Next.js app", async () => {
  const { directory, npm, put, read, run } = await consumer();
  run([
    npm,
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
    "next@16.5.3",
    "react@19.3.1",
    "react-dom@19.3.1",
    "@types/react@19",
    "@types/react-dom@19",
  ]);
  await put(
    "next.config.mjs",
    `import { withGoMapper } from "go-content-mapper/next";
import { fileURLToPath } from "node:url";
export default withGoMapper({
  agentRules: false,
  adapterPath: fileURLToPath(new URL("./adapter.mjs", import.meta.url)),
  output: "standalone",
  experimental: { turbopackFileSystemCacheForBuild: true },
});`,
  );
  await put(
    "adapter.mjs",
    `import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
export default {
  name: "verify-missing-worker",
  async onBuildComplete({ projectDir }) {
    if (!process.env.MAPPER_TEST_DROP_WORKERS) return;
    const assets = join(projectDir, ".go-mapper/turbopack");
    for (const name of await readdir(assets)) {
      if (name.startsWith("worker-")) await unlink(join(assets, name));
    }
  },
};`,
  );
  await put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        types: ["node"],
        target: "ES2024",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        jsx: "react-jsx",
      },
      include: ["next-env.d.ts", "app/**/*.ts", "app/**/*.tsx", ".next/types/**/*.ts"],
      contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    }),
  );
  await put(
    "app/next-config.ts",
    `import type { NextConfig } from "next";
import { withGoMapper } from "go-content-mapper/next";
const config: NextConfig = { output: "standalone", turbopack: { rules: { "*.txt": { type: "text" } } } };
export const configured = withGoMapper(config);
`,
  );
  await put(
    "go/state/state.go",
    `package state
import "sync/atomic"
var value atomic.Int32
func Next() int32 { return value.Add(1) }
`,
  );
  await put(
    "go/api/api.go",
    `package api
import "example.org/service/go/state"
func Next() int32 {return state.Next()}
func Label() string {return "Go prerender"}
`,
  );
  const jobs = (label: string) => `package jobs
import ("example.org/service/go/state"; "os")
func Next() int32 {return state.Next()}
func init() {
  if path := os.Getenv("MAPPER_TEST_INIT"); path != "" {
    if err := os.WriteFile(path, []byte("${label}"), 0600); err != nil { panic(err) }
  }
}
`;
  const route = (includeJobs: boolean) => `import { Next as api } from "../../../go/api/api.go";
${includeJobs ? 'import { Next as jobs } from "../../../go/jobs/jobs.go";' : ""}
export async function GET() {
  return Response.json([await api(), ${includeJobs ? "await jobs(), " : ""}await api()]);
}
`;
  await put("go/jobs/jobs.go", jobs("original"));
  await put("app/api/count/route.ts", route(true));
  await put(
    "app/layout.tsx",
    `import type { ReactNode } from "react";
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
  );
  await put(
    "app/actions.ts",
    `"use server";
import { cookies } from "next/headers";
import { Label } from "../go/api/api.go";
export async function save() {
  (await cookies()).set("mapper", (await Label()).replace(" ", "-"));
}`,
  );
  await put(
    "app/page.tsx",
    `import { Label } from "../go/api/api.go";
import { save } from "./actions";
export default async function Page() {
  const label = await Label();
  return <main><p>{process.env.MAPPER_TEST_INIT ? "Rendered by the standalone server" : label}</p><form action={save}><button>Save</button></form></main>;
}`,
  );
  const cli = join(directory, "node_modules/go-content-mapper/dist/cli/index.js");
  const build = (dropWorkers = false) =>
    runNode([cli, "next", "build"], {
      cwd: directory,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", MAPPER_TEST_DROP_WORKERS: dropWorkers ? "1" : "" },
    });
  const deployment = await mkdtemp(join(tmpdir(), "next mapper deploy-"));
  onTestFinished(() => rm(deployment, { recursive: true, force: true, maxRetries: 4 }));

  async function verify(
    name: string,
    expected: number[],
    initContents?: string,
    checkPage?: (url: string) => Promise<void>,
  ) {
    const result = build();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const moved = join(deployment, name);
    await rename(join(directory, ".next/standalone"), moved);
    for await (const marker of glob("**/*.gomarker", { cwd: join(moved, ".next/static") })) {
      throw new Error("Found Go binding marker in standalone public assets: " + marker);
    }

    // A standalone server has to work with the Go files unavailable even at their build path.
    const source = join(directory, "go");
    await rename(source, source + "-hidden");
    try {
      await startStandalone(moved, async (url, init) => {
        const response = await fetch(url + "/api/count", { signal: AbortSignal.timeout(15_000) });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const initialized = await readFile(init, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") {
            throw error;
          }
        });
        expect(initialized).toBe(initContents);
        await checkPage?.(url);
      });
    } finally {
      await rename(source + "-hidden", source);
    }
  }

  await verify("grouped", [1, 2, 3], "original", async (url) => {
    const page = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("<p>Go prerender</p>");
    const action = html.match(/\bname="(\$ACTION_ID_[^"]+)"/)?.[1];
    if (!action) {
      throw new Error("Missing the rendered Server Action form field");
    }
    const form = new FormData();
    form.set(action, "");
    const saved = await fetch(url, {
      method: "POST",
      headers: { origin: url },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("set-cookie")).toContain("mapper=Go-prerender");
  });
  await put("app/api/count/route.ts", route(false));
  await put("go/jobs/jobs.go", jobs("removed"));
  await verify("warm", [1, 2]);
  await put("app/api/count/route.ts", route(true));
  const pkg = JSON.parse(await read("package.json"));
  pkg["go-content-mapper"] = { isolate: ["./go/jobs"] };
  await put("package.json", JSON.stringify(pkg));
  await verify("isolated", [1, 1, 2], "removed");

  const failed = build(true);
  expect(failed.status).toBe(1);
  expect(failed.stderr).toMatch(/ENOENT.*copyfile.*worker-/);
}, 240_000);
