import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, cp, readdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, onTestFinished, test } from "vitest";
import { node, root, runNode } from "../support/process.js";

async function exercise(cwd: string, production: boolean) {
  const entry = production
    ? ["go-content-mapper/prebuilt", "dist/main.js"]
    : ["go-content-mapper/register", "src/main.ts"];
  const child = spawn(node, ["--import", ...entry], {
    cwd,
    windowsHide: true,
    env: { ...process.env, PORT: "0", ...(production ? { PATH: "" } : {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  try {
    const lines = createInterface({ input: child.stdout });
    const [address] = await Promise.race([
      once(lines, "line"),
      closed.then(() => {
        throw new Error("Server stopped: " + errors);
      }),
    ]);
    const post = (body: string, type = "text/csv") =>
      fetch(address + "/analyze", {
        method: "POST",
        headers: { "content-type": type },
        body,
        signal: AbortSignal.timeout(60000),
      });
    const sample = await post(await readFile(join(cwd, "sample.csv"), "utf8"), "text/csv; charset=utf-8");
    expect(sample.status, errors).toBe(200);
    expect(await sample.json()).toEqual({ columns: ["city", "country"], rows: 2 });
    for (const input of ["", "x,y\n1", 'x,y\n1,"unfinished']) {
      const response = await post(input);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.stringMatching(/^invalid CSV:/) });
    }
    const quoted = await post('이름,내용\n가,"a\nb"');
    expect(await quoted.json()).toEqual({ columns: ["이름", "내용"], rows: 1 });
    expect((await post("hello", "text/plain")).status).toBe(415);
    expect((await post("x".repeat(65537))).status).toBe(413);
  } finally {
    child.kill();
    await closed;
  }
}

test("the Fastify example serves CSV through both Node preloads", async () => {
  const base = await mkdtemp(join(tmpdir(), "fastify-csv-"));
  onTestFinished(() => rm(base, { recursive: true, force: true, maxRetries: 4 }));
  const cwd = join(base, "examples/fastify");
  for (const file of [
    ".npmrc",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "go.mod",
    "sample.csv",
    "src",
  ]) {
    await cp(join(root, "examples/fastify", file), join(cwd, file), { recursive: true, dereference: true });
  }
  const pkg = join(base, "bazel-bin/packages/go-content-mapper/pkg");
  for (const file of ["package.json", "dist"]) {
    const local = join("packages/go-content-mapper", file);
    await cp(join(root, local), join(pkg, file), { recursive: true, dereference: true });
  }
  // Bazel tree artifacts retain read-only directory modes when copied.
  const dist = join(pkg, "dist");
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) {
      await chmod(join(entry.parentPath, entry.name), 0o755);
    }
  }

  const npm = process.env.npm_execpath;
  if (!npm) {
    throw new Error("Set npm_execpath to the npm CLI");
  }
  function run(...args: string[]) {
    const result = runNode([npm!, ...args], { cwd });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  }
  run("ci", "--no-fund", "--no-audit", "--prefer-offline", "--ignore-scripts");
  execFileSync("go", ["test", "./..."], { cwd });
  run("run", "check");
  await exercise(cwd, false);
  run("run", "build");
  await rm(join(cwd, "src"), { recursive: true });
  await exercise(cwd, true);
}, 180000);
