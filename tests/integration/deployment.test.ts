import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { bundleCli, runNode } from "../support/process.js";

async function packagedApp(entry: string, workerCount: number) {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-deploy-"));
  const buildDirectory = join(directory, "build");
  const installDirectory = join(directory, "install");
  const inputDirectory = join(directory, "inputs");
  const emptyPath = join(directory, "empty-path");
  const disposable = new Set<string>();
  onTestFinished(async () => {
    for (const file of disposable) await rm(file, { force: true });
    for (const path of [buildDirectory, installDirectory, inputDirectory, emptyPath, directory]) {
      await rmdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  });

  await mkdir(installDirectory);
  await mkdir(inputDirectory);
  await mkdir(emptyPath);
  const build = runNode([bundleCli, "build", entry, "--out-dir", buildDirectory]);
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const files = await readdir(buildDirectory);
  for (const file of files) disposable.add(join(buildDirectory, file));
  expect(files).toHaveLength(workerCount + 1);
  expect(files).toContain("app.mjs");
  for (const file of files) {
    if (file !== "app.mjs") expect(file).toMatch(/^worker-[a-f0-9]{64}(?:\.exe)?$/);
    const destination = join(installDirectory, file);
    disposable.add(destination);
    await copyFile(join(buildDirectory, file), destination);
  }
  const input = async (name: string, source: Uint8Array) => {
    const destination = join(inputDirectory, name);
    disposable.add(destination);
    await writeFile(destination, source);
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(PATH|NODE_PATH|NODE_OPTIONS|GO.*)$/i.test(key)));
  env.PATH = emptyPath;
  env.GO_MAPPER_TRANSPORT = "unused-in-a-prebuilt-app";
  const app = (...args: string[]) => runNode([join(installDirectory, "app.mjs"), ...args], { cwd: inputDirectory, env });
  return { app, input, installDirectory, files };
}

test("a packaged worker reads and hashes files without a Go toolchain or node_modules", async () => {
  const { app, input, installDirectory, files } = await packagedApp("tests/fixtures/files/app.ts", 1);
  const bytes = Buffer.from([0, 255, 21, 244, 10, 40]);
  await input("data.bin", bytes);
  await input("empty.bin", Buffer.alloc(0));

  for (const [file, expected] of [["data.bin", bytes], ["empty.bin", Buffer.alloc(0)]] as const) {
    const result = app(file);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      size: String(expected.length), sha256: createHash("sha256").update(expected).digest("hex"),
    });
  }
  const missing = app("absent.bin");
  expect(missing.status).toBe(1);
  expect(missing.stderr).toMatch(/absent\.bin/);
  expect(await readdir(installDirectory)).toEqual(files);
});

test("packaged calls preserve native integers and structure arguments", async () => {
  const { app } = await packagedApp("tests/fixtures/native.ts", 2);
  const result = app();
  expect(result.status, result.stderr).toBe(0);
  const [, nativeMax, roundTrip, rejected] = (JSON.parse(result.stdout) as {
    native: [unknown, unknown, { ready: boolean; native: unknown; items: unknown[] }, { reason: string }[]];
  }).native;
  expect(roundTrip.ready).toBe(true);
  expect(roundTrip.native).toEqual(nativeMax);
  expect(roundTrip.items).toEqual([{ count: { bigint: "9223372036854775807" }, note: "한글" }]);
  expect(rejected[1].reason).toBe("native must be nonnegative");
});
