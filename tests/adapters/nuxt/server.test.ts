import { glob, mkdtempDisposable, readFile, readdir, realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { appServer, get } from "../../support/app-server.js";
import { consumer } from "../../support/consumer.js";
import { waitUntil } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

test("Nitro routes and Nuxt SSR reload Go and deploy together on Node", async () => {
  const { directory: fixture, put, read, tsc } = await consumer("nuxt_consumer");
  // Vite checks resolved paths, but Windows TEMP can contain a short name such as RUNNER~1.
  const directory = await realpath(fixture);
  const cli = join(directory, "node_modules/nuxt/bin/nuxt.mjs");
  const env = { NUXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "" };
  const ready = basename(directory);
  const serve = appServer(ready, env);
  await put("public/ready.txt", ready);
  await put(
    "nuxt.config.ts",
    `export default defineNuxtConfig({
    compatibilityDate: "2026-01-01",
    devtools: { enabled: false },
    modules: ["go-content-mapper/nuxt"]
  })`,
  );
  // Replace the consumer's manual mapper configuration with Nuxt's project references.
  await put(
    "tsconfig.json",
    JSON.stringify({
      files: [],
      references: [{ path: "./.nuxt/tsconfig.app.json" }, { path: "./.nuxt/tsconfig.server.json" }],
    }),
  );
  const update = (label: string) =>
    put(
      "server/products.go",
      `package products
const Source = "import.meta.url process.env.NODE_ENV typeof window"
func CatalogLabel() string { return "${label}" }`,
    );
  await update("Go menu");
  await put(
    "server/api/products.get.ts",
    `import { CatalogLabel, Source } from "../products.go";
export default defineEventHandler(async () => Source + ": " + await CatalogLabel());`,
  );
  await put(
    "catalog/title.go",
    `package catalog
import "example.org/service/server"
func PageTitle() string { return "SSR " + products.CatalogLabel() }`,
  );
  await put(
    "app/plugins/catalog.server.ts",
    `import { PageTitle } from "../../catalog/title.go";
export default defineNuxtPlugin(async () => {
  const label = useState("catalog-label", () => "");
  label.value = await PageTitle();
});`,
  );
  await put(
    "app/app.vue",
    `<script setup lang="ts">
const label = useState<string>("catalog-label")
</script>
<template><p>{{ label }}</p></template>`,
  );

  const prepare = runNode([cli, "prepare"], { cwd: directory, env: { ...process.env, ...env } });
  expect(prepare.status, prepare.stdout + prepare.stderr).toBe(0);
  tsc("--noEmit", "-p", ".nuxt/tsconfig.server.json");
  tsc("--noEmit", "-p", ".nuxt/tsconfig.app.json");

  async function check(url: string, label: string) {
    const route = await get(url + "/api/products", { signal: AbortSignal.timeout(60_000) });
    expect(await route.text()).toBe(`import.meta.url process.env.NODE_ENV typeof window: ${label}`);
    for (let i = 0; i < 2; i++) {
      const page = await get(url);
      expect(await page.text()).toContain(`<p>SSR ${label}</p>`);
    }
  }

  await using work = await mkdtempDisposable(join(tmpdir(), "nuxt-workers-"));
  const workers = async () =>
    (await readdir(work.path)).filter((name) => name.startsWith("go-mapper-worker-"));
  // Nitro skips graceful worker shutdown in CI and test mode. Exercise the
  // development lifecycle that awaits the close hooks before termination.
  const dev = {
    TMPDIR: work.path,
    TEMP: work.path,
    TMP: work.path,
    NODE_ENV: "development",
    TEST: "",
    CI: "",
    GITHUB_ACTIONS: "",
  };
  await serve(directory, [cli, "dev", "--no-fork"], dev, async (url) => {
    await check(url, "Go menu");
    expect(await workers()).toHaveLength(2);
    // Reload Nitro without invalidating either Go package. Only the old
    // server's close hook can retire both sets of worker files.
    const route = "server/api/products.get.ts";
    await put(route, (await read(route)) + "\n// Reload Nitro\n");
    await waitUntil(async () => (await workers()).length === 0, "previous Nitro worker cleanup");
    await check(url, "Go menu");
    await update("New menu");
    await waitUntil(async () => (await workers()).length === 0, "Go revision invalidation");
    await check(url, "New menu");
  });

  const build = runNode([cli, "build", "--preset", "node-server"], {
    cwd: directory,
    env: { ...process.env, ...env },
  });
  expect(build.status, build.stdout + build.stderr).toBe(0);
  await using deploy = await mkdtempDisposable(join(tmpdir(), "nuxt-deploy-"));
  const output = join(deploy.path, ".output");
  await rename(join(directory, ".output"), output);
  await rename(directory, join(deploy.path, "source"));
  const assets = await readdir(join(output, "server/go"));
  expect(assets).toContain("mapper.node");
  expect(assets.some((name) => name.startsWith("worker-"))).toBe(true);
  const cwd = join(output, "public");
  for await (const file of glob("**/*", { cwd, withFileTypes: true })) {
    if (!file.isFile()) {
      continue;
    }
    expect(file.name).not.toMatch(/\.node$|^worker-|\.go$/);
    expect(await readFile(join(file.parentPath, file.name), "utf8")).not.toMatch(
      /CatalogLabel|PageTitle|mapper\.node/,
    );
  }
  await serve(output, ["server/index.mjs"], { PATH: "" }, (url) => check(url, "New menu"));
}, 180_000);
