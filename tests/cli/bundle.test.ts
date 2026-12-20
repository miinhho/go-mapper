import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { bundleCli, runNode } from "../support/process.js";

async function packagedApp(entry: string, workerCount: number) {
  const directory = await mkdtemp(join(tmpdir(), "go-mapper-deploy-"));
  const buildDirectory = join(directory, "build");
  const installDirectory = join(directory, "install");
  const inputDirectory = join(directory, "inputs");
  const emptyPath = join(directory, "empty-path");
  const disposable = new Set<string>();
  onTestFinished(async () => {
    for (const file of disposable) {
      await rm(file, { force: true });
    }
    for (const path of [buildDirectory, installDirectory, inputDirectory, emptyPath, directory]) {
      await rmdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
    }
  });

  await mkdir(installDirectory);
  await mkdir(inputDirectory);
  await mkdir(emptyPath);
  // Only type-check the deployed apps. Other Bazel targets may have left
  // unrelated TypeScript sources in the shared output directory.
  const build = runNode([
    bundleCli,
    "build",
    entry,
    "--project",
    "tests/fixtures/tsconfig.deployment.json",
    "--out-dir",
    buildDirectory,
  ]);
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const published = await readdir(buildDirectory);
  for (const file of published) {
    disposable.add(join(buildDirectory, file));
  }
  const files = published.filter((file) => file !== ".go-mapper-build");
  const required = ["app.mjs", "mapper.node"];
  expect(files).toEqual(expect.arrayContaining(required));
  const workerFiles = files.filter((file) => !required.includes(file));
  expect(workerFiles).toHaveLength(workerCount);
  for (const worker of workerFiles) {
    expect(worker).toMatch(/^worker-[A-Z0-9]{8}(?:\.exe)?$/);
  }
  for (const file of files) {
    const destination = join(installDirectory, file);
    disposable.add(destination);
    await copyFile(join(buildDirectory, file), destination);
  }
  const input = async (name: string, source: Uint8Array) => {
    const destination = join(inputDirectory, name);
    disposable.add(destination);
    await writeFile(destination, source);
  };
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(PATH|NODE_PATH|NODE_OPTIONS|GO.*)$/i.test(key)),
  );
  env.PATH = emptyPath;
  const app = (...args: string[]) =>
    runNode([join(installDirectory, "app.mjs"), ...args], { cwd: inputDirectory, env });
  return { app, input, installDirectory, files };
}

describe("packaged worker calls", () => {
  test("a packaged worker reads and hashes files without a Go toolchain or node_modules", async () => {
    const { app, input, installDirectory, files } = await packagedApp("tests/fixtures/files/app.ts", 1);
    const bytes = Buffer.from([0, 255, 21, 244, 10, 40]);
    await input("data.bin", bytes);
    await input("empty.bin", Buffer.alloc(0));

    for (const [file, expected] of [
      ["data.bin", bytes],
      ["empty.bin", Buffer.alloc(0)],
    ] as const) {
      const result = app(file);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        size: String(expected.length),
        sha256: createHash("sha256").update(expected).digest("hex"),
      });
    }
    const missing = app("absent.bin");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/absent\.bin/);
    expect(await readdir(installDirectory)).toEqual(files);
  });

  test("packaged calls preserve native integers and structure arguments", async () => {
    const { app } = await packagedApp("tests/fixtures/native_result/bundled.ts", 1);
    const result = app();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("verified");
  });
});

test("checks the selected entry and replaces only managed bundle output", async () => {
  const { directory, helper, put } = await goProject();
  const scratch = await mkdtemp(join(await realpath(tmpdir()), "go-mapper-rebuild-"));
  onTestFinished(async () => {
    expect(dirname(await realpath(scratch))).toBe(await realpath(tmpdir()));
    await rm(scratch, { recursive: true, force: true });
  });
  const output = join(scratch, "app");
  const entry = join(directory, "entry.ts");
  const runBuild = (...flags: string[]) =>
    runNode([bundleCli, "build", entry, "--out-dir", output, ...flags]);
  const runApp = () => runNode([join(output, "app.mjs")]);
  const workerFiles = async () => (await readdir(output)).filter((file) => file.startsWith("worker-"));
  const program = 'import { Value } from "./api.go";\nconsole.log(await Value());\n';
  const invalid =
    'import { Value } from "./api.go";\nconst value: string = await Value();\nconsole.log(value);\n';

  await put("entry.ts", invalid);
  const failedFirst = runBuild();
  expect(failedFirst.status).toBe(1);
  expect(failedFirst.stderr).toContain("TS2322");
  await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });

  await put("entry.ts", program);
  await put("other.ts", "export {};\n");
  await put("tsconfig.other.json", JSON.stringify({ files: ["other.ts"] }));
  const excluded = runBuild("--project", join(directory, "tsconfig.other.json"));
  expect(excluded.status).toBe(1);
  expect(excluded.stderr).toContain("does not include");

  await put("entry.ts", 'import { GetValue } from "go-fixture-value";\nconsole.log(await GetValue());\n');
  await put("value-alias.ts", 'export { Value as GetValue } from "./api.go";\n');
  await put(
    "tsconfig.alias.json",
    JSON.stringify({
      extends: "./tsconfig.json",
      compilerOptions: { paths: { "go-fixture-value": ["./value-alias.ts"] } },
    }),
  );
  const built = runBuild("--project", join(directory, "tsconfig.alias.json"));
  expect(built.status, built.stderr).toBe(0);
  expect(runApp()).toMatchObject({ status: 0, stdout: expect.stringMatching(/^30\r?\n$/) });
  const firstWorkers = await workerFiles();
  expect(firstWorkers).toHaveLength(1);

  await put("entry.ts", invalid);
  const failedUpdate = runBuild();
  expect(failedUpdate.status).toBe(1);
  expect(failedUpdate.stderr).toContain("TS2322");
  expect(await workerFiles()).toEqual(firstWorkers);
  expect(runApp()).toMatchObject({ status: 0, stdout: expect.stringMatching(/^30\r?\n$/) });

  // A recognizable file name alone cannot prove ownership.
  const marker = join(output, ".go-mapper-build");
  const ownership = await readFile(marker);
  await rm(marker);

  await put("entry.ts", program);
  const unmarked = runBuild();
  expect(unmarked.status).toBe(1);
  expect(unmarked.stderr).toContain("does not manage");
  expect(await workerFiles()).toEqual(firstWorkers);
  await writeFile(marker, ownership);

  await put("helper.go", helper().replace("return 30", "return 42"));
  const rebuilt = runBuild();
  expect(rebuilt.status, rebuilt.stderr).toBe(0);
  expect(runApp()).toMatchObject({ status: 0, stdout: expect.stringMatching(/^42\r?\n$/) });
  const updatedWorkers = await workerFiles();
  expect(updatedWorkers).toHaveLength(1);
  expect(updatedWorkers).not.toEqual(firstWorkers);

  const addon = join(output, "mapper.node");
  const original = await readFile(addon);
  await writeFile(addon, "local edit");
  expect(runBuild().stderr).toContain("does not manage");
  expect(await readFile(addon, "utf8")).toBe("local edit");
  await writeFile(addon, original);

  const unrelated = join(output, "keep.txt");
  await writeFile(unrelated, "keep");
  const refused = runBuild();
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("does not manage");
  expect(await readFile(unrelated, "utf8")).toBe("keep");
  expect(await workerFiles()).toEqual(updatedWorkers);
});

test("bundled Go code inherits the Node worker thread's search paths", async () => {
  const { directory, put } = await goProject();
  await put(
    "lookup.go",
    `package fixture

import (
  "os"
  "os/exec"
)

func Lookup() (string, error) { return exec.LookPath("mapper-fixture-tool") }
func Env(key string) string { return os.Getenv(key) }
`,
  );
  await put(
    "entry.ts",
    `import { parentPort } from "node:worker_threads";
import { Env, Lookup } from "./lookup.go";
parentPort!.postMessage([await Lookup(), await Env("PATH"), await Env("LD_LIBRARY_PATH"), await Env("DYLD_LIBRARY_PATH")]);
`,
  );
  const output = join(directory, "dist");
  const result = runNode([bundleCli, "build", join(directory, "entry.ts"), "--out-dir", output]);
  expect(result.status, result.stderr).toBe(0);

  const tool = process.platform === "win32" ? "mapper-fixture-tool.exe" : "mapper-fixture-tool";
  await put(tool, "");
  await chmod(join(directory, tool), 0o755);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  for (const key of process.platform === "win32" ? ["Path", "PATH"] : ["PATH"]) {
    const thread = new Worker(join(output, "app.mjs"), {
      execArgv: [],
      env: { ...env, [key]: directory, LD_LIBRARY_PATH: directory, DYLD_LIBRARY_PATH: directory },
    });
    try {
      const [message] = await once(thread, "message");
      expect(message).toEqual([join(directory, tool), directory, directory, directory]);
    } finally {
      await thread.terminate();
    }
  }
});
