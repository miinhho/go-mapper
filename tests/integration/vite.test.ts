import { join } from "node:path";
import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { root, runNode } from "../support/process.js";

test("Vite invalidates Go imports and closes only the current server's workers", async () => {
  const { directory, put } = await goProject();
  await put(
    "a/api.go",
    'package a\nimport "os"\nfunc PID() int32 { return int32(os.Getpid()) }\nfunc Value() string { return "a"+suffix }\n',
  );
  await put("a/helper.go", 'package a\nconst suffix="1"\n');
  await put("c/api.go", 'package c\nconst Label = prefix+"!"\n');
  await put("c/helper.go", 'package c\nconst prefix="old"\n');
  await put("server.ts", 'export { PID, Value } from "./a/api.go"; export {Label} from "./c/api.go";');
  const result = runNode([join(root, "tests/fixtures/vite/dev.mjs")], { cwd: directory });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("Vite SSR links a shared worker across minified chunks without a Go toolchain at runtime", async () => {
  const { directory, put } = await goProject();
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
  await put(
    "build.mjs",
    `import { build } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";

await build({
  configFile: false,
  plugins: [goModulePlugin()],
  build: {
    ssr: "server.ts",
    minify: true,
    rolldownOptions: {
      output: { entryFileNames: "server.mjs", chunkFileNames: "routes/[hash].mjs" },
    },
  },
});`,
  );
  const built = runNode(["build.mjs"], { cwd: directory });
  expect(built.status, built.stdout + built.stderr).toBe(0);
  const result = runNode(["dist/server.mjs"], { cwd: directory, env: { ...process.env, PATH: "" } });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("a z true");
});
