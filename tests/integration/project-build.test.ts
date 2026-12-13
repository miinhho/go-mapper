import { readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { runNode } from "../support/process.js";

test("incremental tsc and the installed CLI produce a movable Node ESM application", async () => {
  const { directory, put, tsc, run, read, build, npm } = await consumer();
  const config = "tsconfig.app.json";
  await put(
    config,
    JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { incremental: true, sourceMap: true } }),
  );
  await put(
    "src/number/a.go",
    'package number\nimport "os"\nfunc First() int32 {return int32(os.Getpid())}\n',
  );
  await put(
    "src/number/b.go",
    'package number\nimport "os"\nfunc Second() int32 {return int32(os.Getpid())}\nfunc Value() int32{return 12}\n',
  );
  await put("src/model/model.go", "package model\ntype Item struct{ Title string }\n");
  await put("src/sub/exports.mts", 'export {First} from "../number/a.go";');
  await put(
    "src/main.ts",
    `import type {Item} from "./model/model.go";
 import { First } from "./sub/exports.mjs";
 import * as calc from "./number/b.go";
 const more = await import("./number/a.go");
 const item: Item | null=null;
 console.log(await First()===await calc.Second(),await calc.Value(),await more.First()===await First(),item,"./number/a.go");`,
  );
  const emit = () => tsc("-p", config);
  const link = () => build("--project", config);
  emit();
  const snapshot = () =>
    Promise.all(
      ["dist/main.js", "dist/main.js.map", "dist/sub/exports.mjs", "dist/sub/exports.mjs.map"].map(read),
    );
  const untouched = await snapshot();
  await put("dist/unrelated.js", "// user file");
  link();
  expect(await snapshot()).toEqual(untouched);
  const workers = async () =>
    (await readdir(join(directory, "dist/.go"))).filter((n) => n.startsWith("worker-"));
  expect(await workers()).toHaveLength(1);
  expect(
    (await readdir(join(directory, "dist/.go"))).filter((n) => n.endsWith(".mjs") && n !== "register.mjs"),
  ).toHaveLength(2);
  const js = await read("dist/main.js");
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe(
    "true 12 true null ./number/a.go",
  );
  expect(await read("dist/unrelated.js")).toBe("// user file");
  expect(JSON.parse(await read("dist/main.js.map")).sources).toEqual(["../src/main.ts"]);
  const before = await workers();
  await put("src/number/b.go", "package number\nfunc Broken(\n");
  expect(() => link()).toThrow();
  expect(await workers()).toEqual(before);
  expect(await read("dist/main.js")).toBe(js);
  expect(await snapshot()).toEqual(untouched);
  await put(
    "src/number/b.go",
    'package number\nimport "os"\nfunc Second() int32 {return int32(os.Getpid())}\nfunc Value() int32{return 15}\n',
  );
  emit();
  link();
  expect(await workers()).toHaveLength(1);
  expect(await workers()).not.toEqual(before);
  expect(await read("dist/main.js")).toBe(js);
  expect(await snapshot()).toEqual(untouched);
  await put("dist/.go/keep", "mine");
  expect(() => link()).toThrow(/unmanaged/);
  expect(await read("dist/.go/keep")).toBe("mine");
  await rm(join(directory, "dist/.go/keep"));
  // A fresh production install receives the tarball and compiled files only.
  await put("deploy/package.json", JSON.stringify({ type: "module" }));
  const deploy = join(directory, "deploy");
  const archive = (await readdir(directory)).find((n) => n.endsWith(".tgz"));
  run(
    [
      npm,
      "install",
      "--omit=dev",
      "--ignore-scripts",
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      "../" + archive,
    ],
    deploy,
  );
  await rename(join(directory, "dist"), join(deploy, "app"));
  await rm(join(directory, "node_modules"), { recursive: true, force: true });
  await rm(join(directory, "src"), { recursive: true, force: true });
  for (const dependency of ["typescript", "esbuild"]) {
    await expect(readdir(join(deploy, "node_modules", dependency))).rejects.toMatchObject({ code: "ENOENT" });
  }
  const result = runNode(["--import", "go-content-mapper/prebuilt", "app/main.js"], {
    cwd: deploy,
    env: { ...process.env, PATH: "", NODE_OPTIONS: "" },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("true 15 true null ./number/a.go");
});

test("the default project drops stale bindings after its last runtime import disappears", async () => {
  const { put, tsc, build, run, directory } = await consumer();
  await put("src/count.go", "package count\nfunc Count() int32 {return 8}\n");
  await put("src/main.ts", String.raw`import {Count} from "./count\x2ego"; console.log(await Count());`);
  expect(() => build()).toThrow(/Run tsc/);
  tsc();
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("8");
  await put("src/main.ts", 'console.log("done");');
  tsc();
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("done");
  await expect(readdir(join(directory, "dist/.go"))).rejects.toMatchObject({ code: "ENOENT" });
});
