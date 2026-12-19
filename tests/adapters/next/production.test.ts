import { glob, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { app, get } from "./support.js";

const goAssets = ".go-mapper/turbopack";

async function checkMarkers(directory: string) {
  for (const dist of [".next/static", ".next/standalone/.next/static"]) {
    const markers: string[] = [];
    for await (const marker of glob("**/*.gomarker", { cwd: join(directory, dist) })) {
      markers.push(marker);
    }
    expect(markers, dist).toEqual([]);
  }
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
