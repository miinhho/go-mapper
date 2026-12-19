import { join } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { transformFile } from "@swc/core";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { root, runNode } from "../support/process.js";

test("SWC CLI and core share the read-only build with noEmit TypeScript projects", async () => {
  const { directory, put, run, tsc, build, read } = await consumer();
  await put(
    "tsconfig.build.json",
    JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { noEmit: true } }),
  );
  await put("src/server/math.go", "package math\nfunc Count() int32 {return 42}\n");
  await put(
    "src/server/app.ts",
    'const m = await import("./math.go"); console.log(await m.Count());export {};',
  );
  tsc("-p", "tsconfig.build.json");
  const config = {
    sourceMaps: true,
    module: { type: "es6", resolveFully: true },
    jsc: { parser: { syntax: "typescript" }, target: "es2022" },
  } as const;
  await put(".swcrc", JSON.stringify(config));
  const cli = join(root, "node_modules/@swc/cli/bin/swc.js");
  for (const [out, entry] of [
    ["dist", "server/app.js"],
    ["retained", "src/server/app.mjs"],
    ["custom", "server/app.mjs"],
  ]) {
    if (out === "custom") {
      const result = await transformFile(join(directory, "src/server/app.ts"), { ...config, swcrc: false });
      await put(out + "/" + entry, result.code);
      if (!result.map) {
        throw new Error("SWC did not emit the requested source map");
      }
      await put(out + "/" + entry + ".map", result.map);
    } else {
      run([
        cli,
        "src",
        "-d",
        out,
        ...(out === "dist" ? ["--strip-leading-paths"] : ["--out-file-extension", "mjs"]),
      ]);
    }
    const file = out + "/" + entry;
    const snapshot = () => Promise.all([file, file + ".map"].map((p) => readFile(join(directory, p))));
    const before = await snapshot();
    const args = ["--project", "tsconfig.build.json", ...(out === "dist" ? [] : ["--out-dir", out])];
    await put(out + "/obsolete.js", 'import "./missing.go";');
    build(...args);
    expect(await snapshot()).toEqual(before);
    expect(await read(out + "/.go/register.mjs")).not.toContain(directory);
    const result = runNode(["--import", "go-content-mapper/prebuilt", file], {
      cwd: directory,
      env: { ...process.env, PATH: "", NODE_OPTIONS: "" },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("42");
    expect(
      (await readdir(join(directory, out, ".go"))).filter((name) => name.startsWith("worker-")),
    ).toHaveLength(1);
  }
}, 180000);
