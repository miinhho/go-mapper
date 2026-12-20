import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goModulePlugin } from "go-content-mapper/vite";
import { build } from "vite";
import { expect, onTestFinished, test } from "vitest";
import { consumer, useInstallation } from "../../support/consumer.js";
import { goProject } from "../../support/go-project.js";
import { root, runNode } from "../../support/process.js";
import { watchDependencyEdits } from "../../support/rollup-watch.js";

test("Vite SSR runs minified chunks with a shared worker and only production dependencies", async () => {
  const { directory, put, vitePlugin } = await consumer();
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
  await useInstallation(deploy, "production");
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
  const result = runNode([join(root, "tests/adapters/vite/fixtures/watch.mjs")], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("Vite SSR watch recovers from a failed first Go import", async () => {
  const outputs = await watchDependencyEdits(async (root) => {
    const watcher = await build({
      configFile: false,
      root,
      logLevel: "silent",
      plugins: [goModulePlugin()],
      build: { ssr: "entry.js", watch: {} },
    });
    if (!("on" in watcher)) {
      throw new Error("Expected a Vite build watcher");
    }
    return watcher;
  });
  expect(outputs).toEqual(["fixed", "repaired", "updated"]);
});
