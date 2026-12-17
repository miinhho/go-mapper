import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goModulePlugin } from "go-content-mapper/vite";
import { build, createServer } from "vite";
import { expect, onTestFinished, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { goProject, waitUntil } from "../support/go-project.js";
import { root, runNode } from "../support/process.js";

function create(directory: string, ignored: string[] = []) {
  return createServer({
    configFile: false,
    root: directory,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: { ignored } },
    plugins: [goModulePlugin()],
  });
}

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return true;
    }
    throw error;
  }
}

test("Vite reloads Go imports and keeps unrelated workers alive", async () => {
  const { directory, put } = await goProject();
  const api = (prefix: string) => `package a
import "os"
func PID() int32 { return int32(os.Getpid()) }
func Value() string { return "${prefix}"+suffix }
`;
  await put("a/api.go", api("a"));
  await put("a/helper.go", 'package a\nconst suffix="1"\n');
  await put("c/api.go", 'package c\nconst Label = prefix+"!"\n');
  await put("c/helper.go", 'package c\nconst prefix="old"\n');
  await put("server.ts", 'export { PID, Value } from "./a/api.go"; export {Label} from "./c/api.go";');
  const server = await create(directory);
  const load = () => server.ssrLoadModule("/server.ts");
  try {
    await expect(server.transformRequest("/a/api.go")).rejects.toThrow(/Vite Node SSR/);
    let current = await load();
    expect(current.Label).toBe("old!");
    expect(await current.Value()).toBe("a1");
    let pid = await current.PID();

    async function edit(path: string, source: string) {
      const before = current;
      await put(path, source);
      await waitUntil(async () => {
        current = await load();
        return current !== before;
      }, "SSR reload after editing " + path);
    }

    for (const [path, source, value] of [
      ["a/helper.go", 'package a\nconst suffix="2"\n', "a2"],
      ["a/api.go", api("b"), "b2"],
    ]) {
      await edit(path, source);
      expect(await current.Value()).toBe(value);
      await waitUntil(() => exited(pid), "previous worker exit");
      pid = await current.PID();
    }

    await edit("c/helper.go", 'package c\nconst prefix="new"\n');
    expect(current.Label).toBe("new!");
    expect(await current.PID()).toBe(pid);
  } finally {
    await server.close();
  }
});

test("Vite recovers after an initial or subsequent error in a Go sibling", async () => {
  const { directory, put } = await goProject();
  const broken = "package c\nconst prefix =\n";
  await put("c/api.go", 'package c\nconst Label = prefix+"!"\n');
  await put("c/helper.go", broken);
  await put("server.ts", 'export { Label } from "./c/api.go";');
  // Exercise recovery even if Vite skips the second change event for the same file.
  const server = await create(directory, ["**/helper.go"]);
  const load = () => server.ssrLoadModule("/server.ts");
  async function label() {
    try {
      return (await load()).Label;
    } catch (error) {
      if (!String(error).includes("helper.go")) {
        throw error;
      }
      return null;
    }
  }
  try {
    await expect(load()).rejects.toThrow(/helper\.go/);
    await put("c/helper.go", 'package c\nconst prefix="initial"\n');
    await waitUntil(async () => (await label()) === "initial!", "initial recovery");
    await put("c/helper.go", broken);
    await waitUntil(async () => (await label()) === null, "broken sibling rejected");
    await put("c/helper.go", 'package c\nconst prefix="fixed"\n');
    await waitUntil(async () => (await label()) === "fixed!", "recovery after a later edit");
  } finally {
    await server.close();
  }
});

test("Vite retries a failed import when only a local Go dependency changes", async () => {
  const { directory, put, importPath } = await goProject();
  await put("lib/dep.go", "package lib\nfunc (\n");
  await put("api/label.go", `package api\nimport "${importPath}/lib"\nconst Label = lib.Prefix\n`);
  await put("server.ts", 'export { Label } from "./api/label.go";');
  const server = await create(directory, ["**/lib/**"]);
  const load = () => server.ssrLoadModule("/server.ts");
  try {
    await expect(load()).rejects.toThrow(/Prefix/);
    await put("lib/dep.go", 'package lib\nconst Prefix = "fixed"\n');
    await waitUntil(async () => {
      try {
        return (await load()).Label === "fixed";
      } catch (error) {
        if (!String(error).includes("Prefix")) {
          throw error;
        }
        return false;
      }
    }, "SSR recovery after editing a local dependency");
  } finally {
    await server.close();
  }
});

test("closing one Vite server stops only its own worker", async () => {
  const { directory, put } = await goProject();
  await put("a/api.go", 'package a\nimport "os"\nfunc PID() int32 { return int32(os.Getpid()) }\n');
  await put("server.ts", 'export { PID } from "./a/api.go";');
  const first = await create(directory);
  let pid: number;
  try {
    const current = await first.ssrLoadModule("/server.ts");
    pid = await current.PID();
    const second = await create(directory);
    let other: number;
    try {
      other = await (await second.ssrLoadModule("/server.ts")).PID();
      expect(other).not.toBe(pid);
      expect(await current.PID()).toBe(pid);
    } finally {
      await second.close();
    }
    expect(exited(other)).toBe(true);
    expect(await current.PID()).toBe(pid);
  } finally {
    await first.close();
  }
  expect(exited(pid)).toBe(true);
});

test("Vite SSR runs minified chunks with a shared worker and only production dependencies", async () => {
  const { directory, put, vitePlugin, npm, run } = await consumer();
  await put(
    "a/api.go",
    'package a\nimport "os"\nfunc PID() int32 { return int32(os.Getpid()) }\nfunc Value() string {return "a"}\n',
  );
  await put(
    "z/api.go",
    'package z\nimport "os"\nfunc PID() int32 { return int32(os.Getpid()) }\nfunc Value() string {return "z"}\n',
  );
  await put(
    "server.ts",
    `import * as z from "./z/api.go";
const a = await import("./a/api.go");
console.log(await a.Value(), await z.Value(), await a.PID() === await z.PID());`,
  );
  await build({
    configFile: false,
    root: directory,
    logLevel: "error",
    plugins: [await vitePlugin()],
    build: {
      ssr: "server.ts",
      minify: true,
      rolldownOptions: {
        output: { entryFileNames: "server.mjs", chunkFileNames: "routes/[hash].mjs" },
      },
    },
  });
  const deploy = await mkdtemp(join(tmpdir(), "vite-deploy-"));
  onTestFinished(() => rm(deploy, { recursive: true, force: true, maxRetries: 4 }));
  const archive = (await readdir(directory)).find((name) => name.endsWith(".tgz"));
  if (!archive) {
    throw new Error("Missing mapper tarball");
  }
  await writeFile(join(deploy, "package.json"), JSON.stringify({ type: "module" }));
  run(
    [
      npm,
      "install",
      "--omit=dev",
      "--ignore-scripts",
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      join(directory, archive),
    ],
    deploy,
  );
  const installed = await readdir(join(deploy, "node_modules"));
  expect(installed).not.toContain("vite");
  expect(installed).not.toContain("typescript");
  await rename(join(directory, "dist"), join(deploy, "dist"));
  expect(await readdir(join(deploy, "dist/routes"))).toContainEqual(expect.stringMatching(/\.mjs$/));
  const result = runNode(["dist/server.mjs"], {
    cwd: deploy,
    env: { ...process.env, PATH: "", NODE_OPTIONS: "" },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("a z true");
});

test("Vite SSR watch rebuilds after TypeScript and sibling Go edits", async () => {
  const { directory, put } = await goProject();
  await put("a/api.go", "package a\nfunc Value() string { return suffix }\n");
  await put("a/helper.go", 'package a\nconst suffix = "one"\n');
  await put("server.ts", 'import { Value } from "./a/api.go"; console.log("first", await Value());');
  const result = runNode([join(root, "tests/fixtures/vite/watch.mjs")], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
