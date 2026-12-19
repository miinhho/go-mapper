import { createHash } from "node:crypto";
import { join } from "node:path";
import { transformFile } from "@swc/core";
import { expect, test } from "vitest";
import { registrationSource } from "../../../packages/go-content-mapper/dist/build/registration.js";
import { consumer } from "../../support/consumer.js";
import { runNode } from "../../support/process.js";

const preload = ["--import", "go-content-mapper/prebuilt"];
test("the preload handles nested TypeScript and SWC output, workers and other hooks", async () => {
  const { directory, run, put, read, tsc } = await consumer();
  await put("src/server/math.go", "package math\nfunc Value() int32 {return 42}\n");
  await put("src/server/main.ts", 'import {Value} from "./math.go"; console.log(await Value());');
  tsc();
  const swc = await transformFile(join(directory, "src/server/main.ts"), {
    jsc: { target: "es2022", parser: { syntax: "typescript" } },
    module: { type: "es6", resolveFully: true },
    swcrc: false,
  });
  await put("dist/src/server/main.mjs", swc.code);
  const outputs = ["server/main.js", "src/server/main.mjs"];
  const entries = outputs.map((importer, i) => ({ importer, specifier: "./math.go", binding: i + ".mjs" }));
  const code = registrationSource(entries);
  expect(code).toBe(registrationSource(entries.toReversed()));
  expect(code).not.toContain(directory);
  await put("dist/.go/register.mjs", code);
  await put(
    "dist/.go/manifest.json",
    JSON.stringify({
      format: "go-content-mapper/2",
      hashes: { "register.mjs": createHash("sha256").update(code).digest("hex") },
    }),
  );
  // Stand-in bindings isolate resolution from worker compilation.
  await put("dist/.go/0.mjs", "export const Value=()=>10");
  await put("dist/.go/1.mjs", "export const Value=()=>20");
  await put(
    "hook.mjs",
    `import {registerHooks} from "node:module";
 registerHooks({resolve(s,c,next){return next(s==="alias"?"./dist/server/main.js":s,c)}});`,
  );
  await put(
    "run.mjs",
    `import "alias";
 import {Worker} from "node:worker_threads";
 new Worker(new URL("./dist/src/server/main.mjs",import.meta.url));`,
  );
  expect(run(["--import", "./hook.mjs", ...preload, "run.mjs"]).split(/\s+/)).toEqual(["10", "20"]);
  expect(run([...preload, "server/main.js"], join(directory, "dist"))).toBe("10");
  expect(await read("dist/src/server/main.mjs")).toBe(swc.code);
  await put("dist/server/package.json", '{"type":"module"}');
  expect(runNode([...preload, "dist/server/main.js"], { cwd: directory }).stderr).toContain(
    "No prebuilt Go binding",
  );
  await put("dist/.go/register.mjs", "throw new Error('unexpected');");
  expect(runNode([...preload, "dist/src/server/main.mjs"], { cwd: directory }).stderr).toContain(
    "Invalid Go registration",
  );
});

test("unrelated modules work without any Go output", async () => {
  const { run, put } = await consumer();
  await put("dist/main.mjs", 'console.log("ready");');
  expect(run([...preload, "dist/main.mjs"])).toBe("ready");
});
