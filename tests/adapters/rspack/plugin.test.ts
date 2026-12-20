import { existsSync } from "node:fs";
import { cp, mkdtempDisposable, readdir, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { rspack, type Compiler, type Stats } from "@rspack/core";
import { describe, expect, onTestFinished, test } from "vitest";
import { consumer } from "../../support/consumer.js";
import { waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

async function app() {
  const { directory, put } = await consumer();
  const require = createRequire(join(directory, "package.json"));
  const { goModulePlugin }: typeof import("go-content-mapper/rspack") = require("go-content-mapper/rspack");
  return { directory, put, require, goModulePlugin };
}

async function build(compiler: Compiler) {
  try {
    const stats = await promisify(compiler.run.bind(compiler))();
    expect(stats?.hasErrors(), stats?.toString({ all: false, errors: true })).toBe(false);
  } finally {
    await promisify(compiler.close.bind(compiler))();
  }
}

async function project(mode: "development" | "production") {
  const { directory, put, require, goModulePlugin } = await app();
  const output = join(directory, "dist");
  const edit = (value: string) =>
    put("dep/value.go", `package dep\ntype Text = string\nconst Label = "${value}"\n`);
  await edit("first");
  await put(
    "a/api.go",
    `package a
import "example.org/service/dep"
const Snapshot = dep.Label
func Value() dep.Text { return "a-" + dep.Label }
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
  await put(
    "b/api.go",
    'package b\nimport "os"\nfunc Value() string { return "b" }\nfunc PID() int32 { return int32(os.Getpid()) }\n',
  );
  await put("again.js", 'export { Value } from "./a/api.go";');
  await put(
    "entry.js",
    `export { Snapshot } from "./a/api.go";
import { Value as a } from "./a/api.go";
import { Value as b } from "./b/api.go";
import { Value as again } from "./again.js";
export { PID as otherPID } from "./b/api.go";
export { PID, Path } from "./a/worker.go";
export function read() { return Promise.all([a(), b(), again()]); }
`,
  );
  const compiler = rspack({
    mode,
    context: directory,
    target: "node",
    entry: "./entry.js",
    output: { path: output, filename: "server/main.cjs", library: { type: "commonjs2" } },
    plugins: [goModulePlugin()],
  });
  return { directory, put, edit, output, compiler, require };
}

test("a packaged Rspack plugin deploys repeated imports from two Go packages in one worker", async () => {
  const { compiler, output, directory } = await project("production");
  await build(compiler);
  await using deployed = await mkdtempDisposable(join(tmpdir(), "mapper-rspack-"));
  const dist = join(deployed.path, "dist");
  await cp(output, dist, { recursive: true });
  await rm(directory, { recursive: true, force: true });
  const files = await readdir(dist, { recursive: true });
  expect(files.filter((name) => name.endsWith(".node"))).toEqual([join("go", "mapper.node")]);
  const workers = files.filter((name) => name.startsWith(join("go", "worker-")));
  expect(workers).toHaveLength(1);
  const worker = await stat(join(dist, workers[0]));
  expect(worker.mode & 0o111).toBe(process.platform === "win32" ? 0 : 0o111);
  const result = runNode(
    ["-e", 'require("./dist/server/main.cjs").read().then(values => console.log(values.join(",")))'],
    {
      cwd: deployed.path,
      env: { PATH: "", SystemRoot: process.env.SystemRoot },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("a-first,b,a-first");
});

function watchProject({ compiler, output, edit, require }: Awaited<ReturnType<typeof project>>) {
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= promisify(compiler.close.bind(compiler))());
  onTestFinished(close);
  const entry = join(output, "server/main.cjs");
  let pending = Promise.withResolvers<Stats>();
  compiler.watch({}, (error, stats) => {
    if (error) {
      pending.reject(error);
    } else if (stats) {
      pending.resolve(stats);
    }
  });
  function load(stats: Stats) {
    expect(stats.hasErrors(), stats.toString({ all: false, errors: true })).toBe(false);
    delete require.cache[require.resolve(entry)];
    return require(entry);
  }
  async function change(write: () => Promise<void>) {
    pending = Promise.withResolvers<Stats>();
    await write();
    return pending.promise;
  }
  async function rebuild(label: string) {
    return load(await change(() => edit(label)));
  }
  return { initial: pending.promise, load, change, rebuild, close };
}

describe("watch mode", () => {
  test("Rspack watch recovers after a broken Go dependency is fixed", async () => {
    const fixture = await project("development");
    await fixture.put("dep/value.go", "package dep\ntype Text =\n");
    const { initial, change, rebuild } = watchProject(fixture);
    expect((await initial).hasErrors()).toBe(true);
    const bundle = await rebuild("fixed");
    expect(bundle.Snapshot).toBe("fixed");
    expect(await bundle.read()).toEqual(["a-fixed", "b", "a-fixed"]);
    const failed = await change(() => fixture.put("dep/value.go", ""));
    expect(failed.hasErrors()).toBe(true);
    expect((await rebuild("repaired")).Snapshot).toBe("repaired");
  });

  async function startServer() {
    const fixture = await project("development");
    const { initial, load } = watchProject(fixture);
    const server = load(await initial);
    const oldWorker = await server.Path();
    return { fixture, server, oldWorker };
  }

  async function truncateDependency() {
    const { fixture, server, oldWorker } = await startServer();
    await fixture.put("dep/value.go", "");
    await waitUntil(() => !existsSync(oldWorker), "invalidated worker exit");
    return { server, fixture };
  }

  test("a call during an in-place save uses the completed Go source", async () => {
    const { server, fixture } = await truncateDependency();
    const [values] = await Promise.all([server.read(), fixture.edit("saved")]);
    expect(values).toEqual(["a-saved", "b", "a-saved"]);
  });

  test("a dependency left empty reports the Go diagnostic", async () => {
    const { server } = await truncateDependency();
    await expect(server.PID()).rejects.toThrow(/could not import example.org\/service\/dep/);
  });

  test("an existing server sees a restored dependency without editing its importer", async () => {
    const { fixture, server, oldWorker } = await startServer();
    const file = join(fixture.directory, "dep/value.go");
    await rm(file);
    await waitUntil(() => !existsSync(oldWorker), "invalidated worker exit");
    await expect(server.PID()).rejects.toThrow(/example.org\/service\/dep/);

    for (const value of ["second", "third", "last"]) {
      await fixture.put("replacement.tmp", `package dep\ntype Text = string\nconst Label = "${value}"\n`);
      await rename(join(fixture.directory, "replacement.tmp"), file);
    }
    expect(await server.read()).toEqual(["a-last", "b", "a-last"]);
  });

  test("a file excluded from the build does not break calls to a sibling", async () => {
    const { fixture, server, oldWorker } = await startServer();
    await fixture.put("a/worker.go", "//go:build ignore\n\npackage a\n");
    await waitUntil(() => !existsSync(oldWorker), "invalidated worker exit");
    await expect(server.PID()).rejects.toThrow(/excluded/);
    expect(await server.read()).toEqual(["a-first", "b", "a-first"]);
  });

  test("Rspack watch reloads Go edits and reverts, retiring temporary workers", async () => {
    const { initial, load, rebuild, close } = watchProject(await project("development"));
    const otherPids = new Set<number>();
    const workers: { pid: number; path: string }[] = [];
    for (const label of ["first", "second", "first"]) {
      const bundle = workers.length ? await rebuild(label) : load(await initial);
      expect(bundle.Snapshot).toBe(label);
      expect(await bundle.read()).toEqual(["a-" + label, "b", "a-" + label]);
      otherPids.add(await bundle.otherPID());
      const pid = await bundle.PID();
      const path = await bundle.Path();
      expect(existsSync(path)).toBe(true);
      for (const previous of workers) {
        await waitUntil(() => !existsSync(previous.path), "previous executable cleanup");
        expect(() => process.kill(previous.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }
      workers.push({ pid, path });
    }
    await close();
    for (const pid of otherPids) {
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
    for (const { pid, path } of workers) {
      expect(existsSync(path)).toBe(false);
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
  });

  // Re-enable after upgrading fsnotify and verifying worker reuse on Windows (#321, fsnotify/fsnotify#768).
  test.skipIf(process.platform === "win32")("Rspack reuses unchanged Go workers", async () => {
    const { initial, load, rebuild } = watchProject(await project("development"));
    const first = load(await initial);
    await first.read();
    const pid = await first.otherPID();
    for (const label of ["second", "first"]) {
      const bundle = await rebuild(label);
      expect(bundle.Snapshot).toBe(label);
      await bundle.read();
      expect(await bundle.otherPID()).toBe(pid);
    }
  });
});

test("a separate Rspack server can finish a Go call during beforeExit", async () => {
  const { compiler, output } = await project("development");
  await build(compiler);
  const entry = join(output, "server/main.cjs");
  const server = runNode([
    "-e",
    `process.once("beforeExit", async () => console.log(await app.Path()));
     const app = require(${JSON.stringify(entry)});
     app.Path().then(console.log);`,
  ]);
  expect(server.status, server.stderr).toBe(0);
  const [first, last] = server.stdout.trim().split(/\r?\n/);
  expect(last).toBe(first);
  expect(existsSync(last)).toBe(false);
});

test("a web compiler keeps an existing .go rule and emits no native assets", async () => {
  const { directory, put, goModulePlugin } = await app();
  await put("snippet.go", "plain text for the browser");
  await put("browser.js", 'import text from "./snippet.go"; console.log(text);');
  const compiler = rspack({
    context: directory,
    mode: "production",
    target: "web",
    entry: "./browser.js",
    output: { path: join(directory, "dist") },
    module: { rules: [{ test: /\.go$/, type: "asset/source" }] },
    plugins: [goModulePlugin()],
  });
  await build(compiler);
  expect(await readdir(join(directory, "dist"))).toEqual(["main.js"]);
});
