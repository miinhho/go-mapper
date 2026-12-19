import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { build } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

const watcher = await build({
  configFile: false,
  plugins: [goModulePlugin()],
  build: { ssr: "server.ts", watch: {} },
});

async function check(expected, file, source) {
  const { promise, resolve, reject } = Promise.withResolvers();
  function onEvent(event) {
    if (event.code === "ERROR") {
      reject(event.error);
    } else if (event.code === "END") {
      resolve();
    }
  }
  watcher.on("event", onEvent);
  const timer = setTimeout(() => reject(new Error("No build for " + expected)), 40000);
  try {
    if (file) {
      await writeFile(file, source);
    }
    await promise;
    const output = execFileSync(process.execPath, ["dist/server.js"], { encoding: "utf8" });
    assert.equal(output.trim(), expected);
  } finally {
    clearTimeout(timer);
    watcher.off("event", onEvent);
  }
}

try {
  await check("first one");
  await check(
    "second one",
    "server.ts",
    'import { Value } from "./a/api.go"; console.log("second", await Value());',
  );
  await check("second two", "a/helper.go", 'package a\nconst suffix = "two"\n');
} finally {
  await watcher.close();
}
