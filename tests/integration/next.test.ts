import { spawn } from "node:child_process";
import { once } from "node:events";
import { glob, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { waitUntil } from "../support/go-project.js";
import { node, runNode } from "../support/process.js";

const goAssets = ".go-mapper/turbopack";

async function publicMarkers(directory: string) {
  const markers: string[] = [];
  for await (const marker of glob("**/*.gomarker", { cwd: directory })) {
    markers.push(marker);
  }
  return markers;
}

async function withNextServer(
  directory: string,
  command: string[],
  env: NodeJS.ProcessEnv,
  check: (url: string) => Promise<void>,
) {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  const released = once(listener, "close");
  listener.close();
  await released;
  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a port for Next.js");
  }

  const server = spawn(node, command, {
    cwd: directory,
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      PORT: String(address.port),
      HOSTNAME: "127.0.0.1",
      NEXT_TELEMETRY_DISABLED: "1",
      ...env,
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
        throw new Error("Next.js server exited before startup");
      }
      return log.includes("Ready in");
    }, "Next.js server startup");
    await check(`http://127.0.0.1:${address.port}`);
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
import { readFile, writeFile, readdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
export default withGoMapper(async (phase, { defaultConfig }) => {
  await readFile(new URL("./package.json", import.meta.url));
  return {
    agentRules: false,
    adapterPath: fileURLToPath(new URL("./adapter.mjs", import.meta.url)),
    output: process.env.MAPPER_TEST_STANDARD ? undefined : "standalone",
    distDir: defaultConfig.distDir,
    cleanDistDir: false,
    experimental: { turbopackFileSystemCacheForBuild: true },
    compiler: {
      async runAfterProductionCompile({ projectDir }) {
        await writeFile(join(projectDir, "hook-phase.txt"), phase);
        const root = process.env.GO_MAPPER_NEXT_BUILD;
        const {build, isolate} = JSON.parse(await readFile(join(root, "input.json")));
        const files = await readdir(build.imports);
        const rows = [];
        for (const name of files) {
          const {file} = JSON.parse(await readFile(join(build.imports, name)));
          rows.push({key:name.slice(-13), file, native: realpathSync.native(dirname(file))});
        }
        await writeFile(join(projectDir, "diagnostic.json"), JSON.stringify({rows, isolate, native:isolate.map(p=>realpathSync.native(p))}));
        if (process.env.MAPPER_TEST_FAIL_HOOK) throw new Error("Intentional consumer hook failure");
      },
    },
  };
});`,
  );
  await put(
    "adapter.mjs",
    `import { cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
export default {
  name: "verify-next-assets",
  async onBuildComplete({ projectDir }) {
    if (process.env.MAPPER_TEST_PREVIOUS_ASSETS) {
      const destination = join(projectDir, ".next/standalone", ${JSON.stringify(goAssets)});
      await rm(destination, { recursive: true, force: true });
      await mkdir(dirname(destination), { recursive: true });
      await cp(process.env.MAPPER_TEST_PREVIOUS_ASSETS, destination, { recursive: true });
    }
    if (!process.env.MAPPER_TEST_DROP_WORKERS) return;
    const assets = join(projectDir, ${JSON.stringify(goAssets)});
    for (const name of await readdir(assets)) {
      if (!name.startsWith("worker-")) continue;
      await rename(join(assets, name), join(projectDir, name));
      if (process.env.MAPPER_TEST_DROP_WORKERS === "truncate") await writeFile(join(assets, name), "");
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
export const resolved: Promise<NextConfig> = configured("phase-development-server", { defaultConfig: config });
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
  const build = (env: NodeJS.ProcessEnv = {}) =>
    runNode([cli, "next", "build"], {
      cwd: directory,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...env },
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
    expect(await read("hook-phase.txt")).toBe("phase-production-build");
    const moved = join(deployment, name);
    await rename(join(directory, ".next/standalone"), moved);
    expect(await publicMarkers(join(directory, ".next/static"))).toEqual([]);
    expect(await publicMarkers(join(moved, ".next/static"))).toEqual([]);
    const names = await readdir(join(moved, goAssets));
    const manifests = names.filter((name) => /^bindings-.*\.json$/.test(name));
    expect(manifests).toHaveLength(1);
    const [manifest] = manifests;
    const bindings: Record<string, { file: string }> = JSON.parse(
      await readFile(join(moved, goAssets, manifest), "utf8"),
    );
    const workers = new Set(Object.values(bindings).map(({ file }) => file));
    expect(workers.size, (await read("diagnostic.json")) + JSON.stringify(bindings)).toBe(name === "isolated" ? 2 : 1);
    expect(names.sort()).toEqual([".go-mapper-build", manifest, "mapper.node", ...workers].sort());

    // A standalone server has to work with the Go files unavailable even at their build path.
    const source = join(directory, "go");
    await rename(source, source + "-hidden");
    try {
      const init = join(moved, "jobs-init.txt");
      await withNextServer(moved, ["server.js"], { PATH: "", MAPPER_TEST_INIT: init }, async (url) => {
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

  const next = join(directory, "node_modules/next/dist/bin/next");
  const standardBuild = build({ MAPPER_TEST_STANDARD: "1" });
  expect(standardBuild.status, standardBuild.stdout + standardBuild.stderr).toBe(0);
  await withNextServer(
    directory,
    [next, "start", "--hostname", "127.0.0.1"],
    { PATH: "", MAPPER_TEST_STANDARD: "1" },
    async (url) => {
      const response = await fetch(url + "/api/count", { signal: AbortSignal.timeout(15_000) });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([1, 1, 2]);
    },
  );

  for (const [standard, fault] of [
    ["1", "remove"],
    ["", "remove"],
    ["", "truncate"],
  ]) {
    const failed = build({ MAPPER_TEST_DROP_WORKERS: fault, MAPPER_TEST_STANDARD: standard });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(
      fault === "truncate" ? /unexpected contents of worker-/ : /missing worker-/,
    );
    for (const name of await readdir(directory)) {
      if (name.startsWith("worker-")) {
        await rename(join(directory, name), join(directory, goAssets, name));
      }
    }
  }

  const failedHook = build({ MAPPER_TEST_FAIL_HOOK: "1" });
  expect(failedHook.status).toBe(1);
  expect(failedHook.stderr).toContain("Intentional consumer hook failure");
  expect(await publicMarkers(join(directory, ".next/static"))).toEqual([]);
  expect(await publicMarkers(join(directory, ".next/standalone/.next/static"))).toEqual([]);

  await put("app/api/count/route.ts", "export function GET() { return Response.json([]); }");
  await put("app/actions.ts", '"use server"; export async function save() {}');
  await put("go/constants/message.go", 'package constants\nconst Message = "No Go workers"\n');
  await put(
    "app/page.tsx",
    'import { Message } from "../go/constants/message.go"; export default function Page() { return <p>{Message}</p>; }',
  );
  const constantsOnly = build({ MAPPER_TEST_PREVIOUS_ASSETS: join(deployment, "isolated", goAssets) });
  expect(constantsOnly.status, constantsOnly.stdout + constantsOnly.stderr).toBe(0);
  await expect(readdir(join(directory, goAssets))).rejects.toMatchObject({ code: "ENOENT" });
  const standalone = join(directory, ".next/standalone");
  await expect(readdir(join(standalone, goAssets))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await publicMarkers(join(directory, ".next/static"))).toEqual([]);
  expect(await publicMarkers(join(standalone, ".next/static"))).toEqual([]);
  await withNextServer(standalone, ["server.js"], { PATH: "" }, async (url) => {
    const page = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<p>No Go workers</p>");
  });

  await put("app/page.tsx", "export default function Page() { return <p>No Go imports</p>; }");
  const withoutGo = build({ MAPPER_TEST_PREVIOUS_ASSETS: join(deployment, "grouped", goAssets) });
  expect(withoutGo.status, withoutGo.stdout + withoutGo.stderr).toBe(0);
  await expect(readdir(join(directory, goAssets))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readdir(join(standalone, goAssets))).rejects.toMatchObject({ code: "ENOENT" });

  await put(
    "app/api/count/route.ts",
    `import { Label } from "../../../go/api/api.go";
export async function GET() { return new Response(await Label()); }
`,
  );
  await withNextServer(directory, [next, "dev", "--hostname", "127.0.0.1"], {}, async (url) => {
    const label = () => fetch(url + "/api/count", { signal: AbortSignal.timeout(15_000) });
    const initial = await label();
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe("Go prerender");
    await put("go/api/api.go", 'package api\nfunc Label() string { return "Go dev update" }\n');
    await waitUntil(async () => {
      const updated = await label();
      return (await updated.text()) === "Go dev update" && updated.ok;
    }, "updated Next.js Go binding");
  });
}, 240_000);
