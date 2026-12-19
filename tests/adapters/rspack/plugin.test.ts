import { existsSync } from "node:fs";
import { cp, mkdtempDisposable, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { rspack, type Stats } from "@rspack/core";
import { expect, test } from "vitest";
import { consumer } from "../../support/consumer.js";
import { waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

async function project(mode: "development" | "production") {
  const { directory, put } = await consumer();
  const require = createRequire(join(directory, "package.json"));
  const { goModulePlugin }: typeof import("go-content-mapper/rspack") = require("go-content-mapper/rspack");
  const output = join(directory, "dist");
  const edit = (value: string) => put("dep/value.go", `package dep\nconst Label = "${value}"\n`);
  await edit("first");
  await put(
    "a/api.go",
    `package a
import "example.org/service/dep"
func Value() string { return "a-" + dep.Label }
`,
  );
  await put(
    "a/worker.go",
    `package a
import "os"
func PID() int32 { return int32(os.Getpid()) }
func Path() (string, error) { return os.Executable() }
`,
  );
  await put("b/api.go", 'package b\nfunc Value() string { return "b" }\n');
  await put("again.js", 'export { Value } from "./a/api.go";');
  await put(
    "entry.js",
    `import { Value as a } from "./a/api.go";
import { Value as b } from "./b/api.go";
import { Value as again } from "./again.js";
export { PID, Path } from "./a/worker.go";
export function read() { return Promise.all([a(), b(), again()]); }
`,
  );
  const compiler = rspack({
    mode,
    context: directory,
    target: "node",
    entry: "./entry.js",
    output: { path: output, filename: "main.cjs", library: { type: "commonjs2" } },
    plugins: [goModulePlugin()],
  });
  return { directory, edit, output, compiler, require };
}

test("a packaged Rspack plugin deploys repeated imports from two Go packages in one worker", async () => {
  const { compiler, output, directory } = await project("production");
  try {
    const stats = await promisify(compiler.run.bind(compiler))();
    expect(stats?.hasErrors(), stats?.toString({ all: false, errors: true })).toBe(false);
  } finally {
    await promisify(compiler.close.bind(compiler))();
  }
  await using deployed = await mkdtempDisposable(join(tmpdir(), "mapper-rspack-"));
  await cp(output, deployed.path, { recursive: true });
  await rm(directory, { recursive: true, force: true });
  const files = await readdir(deployed.path, { recursive: true });
  expect(files.filter((name) => name.endsWith(".node"))).toEqual([join("go", "mapper.node")]);
  const workers = files.filter((name) => name.startsWith(join("go", "worker-")));
  expect(workers).toHaveLength(1);
  const worker = await stat(join(deployed.path, workers[0]));
  expect(worker.mode & 0o111).toBe(process.platform === "win32" ? 0 : 0o111);
  const result = runNode(
    ["-e", 'require("./main.cjs").read().then(values => console.log(values.join(",")))'],
    {
      cwd: deployed.path,
      env: { PATH: "", SystemRoot: process.env.SystemRoot },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("a-first,b,a-first");
});

test("Rspack watch follows Go dependency edits and reverts, retiring temporary workers", async () => {
  const { compiler, output, edit, require } = await project("development");
  const entry = join(output, "main.cjs");
  const revisions: Stats[] = [];
  let failure: Error | null = null;
  const workers: { pid: number; path: string }[] = [];
  compiler.watch({}, (error, stats) => {
    if (error) {
      failure = error;
    } else if (stats) {
      revisions.push(stats);
    }
  });
  try {
    for (const label of ["first", "second", "first"]) {
      if (workers.length) {
        revisions.length = 0;
        await edit(label);
      }
      await waitUntil(() => !!failure || revisions.length > 0, "Rspack rebuild for " + label);
      if (failure) {
        throw failure;
      }
      const stats = revisions[0];
      expect(stats.hasErrors(), stats.toString({ all: false, errors: true })).toBe(false);
      delete require.cache[require.resolve(entry)];
      const bundle = require(entry);
      expect(await bundle.read()).toEqual(["a-" + label, "b", "a-" + label]);
      const pid = await bundle.PID();
      const path = await bundle.Path();
      expect(existsSync(path)).toBe(true);
      for (const previous of workers) {
        await waitUntil(() => !existsSync(previous.path), "previous executable cleanup");
        expect(() => process.kill(previous.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }
      workers.push({ pid, path });
    }
  } finally {
    await promisify(compiler.close.bind(compiler))();
  }
  for (const { pid, path } of workers) {
    expect(existsSync(path)).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
});
