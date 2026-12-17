import { join } from "node:path";
import { context } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, onTestFinished, test, vi } from "vitest";
import { bind, closeWorkers } from "../../packages/go-content-mapper/dist/adapters/node/binding.js";
import * as watcher from "../../packages/go-content-mapper/dist/adapters/node/watch.js";
import { projectSettings } from "../../packages/go-content-mapper/dist/build/settings.js";
import { WorkerBuild } from "../../packages/go-content-mapper/dist/build/workers.js";
import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import * as compiler from "../../packages/go-content-mapper/dist/compiler/worker-build.js";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test.each([false, true])("rejects stale imported constants after a Go edit (sibling %s)", async (sibling) => {
  const { directory, put } = await goProject({ reload: true });
  const source = "package fixture\nconst Version = 1\n";
  await put("helper.go", "package fixture\n");
  const reader = "func Current() int32 { return Version }\n";
  await put("api.go", (sibling ? "package fixture\n" : source) + reader);
  if (sibling) {
    await put("version.go", source);
  }
  const file = sibling ? "./version.go" : "./api.go";
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { Version } from "${file}";
import { Current } from "./api.go";
import { waitUntil } from "./wait.ts";

assert.equal(await Current(), Version);
const path = new URL("${file}", import.meta.url);
const old = readFileSync(path, "utf8");
writeFileSync(path, old.replace("Version = 1", "Version = 2"));
await waitUntil(async () => {
  try {
    assert.equal(await Current(), Version);
    return false;
  } catch (error) {
    assert.match(String(error), /Go constants changed.*Restart Node/);
    return true;
  }
}, "changed Go constants");
writeFileSync(path, old + "\\n");
assert.equal(await Current(), Version);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("a cold call retries against the latest signature after an edit", async () => {
  const { directory, put } = await goProject();
  await put("api.go", "package fixture\nfunc Value() int32 { return 42 }\n");
  await put("helper.go", "package fixture\n");
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Value } from "./api.go";

const pending = Value();
writeFileSync(new URL("./api.go", import.meta.url),
  "package fixture\\nfunc Value() int64 { return 4294967297 }\\n");
assert.equal(await pending, 4294967297n);
assert.equal(await Value(), 4294967297n);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("an edit retires in-flight calls gracefully and concurrent callers share one lazy build", async () => {
  const { directory, put, helper } = await goProject();
  const path = join(directory, "hold.go");
  await put(
    "hold.go",
    `package fixture

func Hold(entered func()) int32 {
  entered()
  return Value()
}

func Current() int32 { return Value() }
`,
  );

  // Observe real invalidation before submitting any replacement calls.
  const invalidated = Promise.withResolvers<void>();
  const watch = watcher.watchRevision;
  using registration = vi.spyOn(watcher, "watchRevision").mockImplementationOnce((revision, notify) =>
    watch(revision, () => {
      notify();
      invalidated.resolve();
    }),
  );
  using build = vi.spyOn(compiler, "buildWorker");
  const { module, stamp } = analyzeRevision(path);
  const call = bind({ path, module, stamp });
  onTestFinished(closeWorkers);

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  const pending = call("Hold", [
    () => {
      entered.resolve();
      return release.promise;
    },
  ]);
  await Promise.race([entered.promise, pending]);
  expect(registration).toHaveBeenCalledOnce();

  await put("helper.go", helper().replace("return 30", "return 42"));
  await invalidated.promise;
  expect(build).toHaveBeenCalledOnce();

  const updated = await Promise.all([call("Current", []), call("Current", [])]);
  expect(updated).toEqual([42, 42]);
  expect(build).toHaveBeenCalledTimes(2);

  release.resolve();
  await expect(pending).resolves.toBe(30);
});

test("a new Go source invalidates both pending bindings and worker compilation", async () => {
  const { directory, put } = await goProject();
  const file = join(directory, "api.go");
  const settings = projectSettings(directory);
  const build = new WorkerBuild(settings, [file]);
  const { id } = build.binding(file);

  await put("extra.go", "package fixture\nfunc Extra() int32 { return 1 }\n");
  expect(() => build.binding(file)).toThrow("Go sources changed between imports");
  await expect(build.compile(id)).rejects.toThrow("sources changed while building");

  const fresh = new WorkerBuild(settings, [file]);
  expect(fresh.binding(file).revision.module.signatures.map(({ name }) => name)).toContain("Extra");
});

test("rejects mixed sibling revisions and shares one worker on a stable rebuild", async () => {
  const { directory, put, helper } = await goProject();
  await put(
    "entry.ts",
    'import { PID } from "./api.go";\nimport { SiblingPID } from "./helper.go";\nconsole.log(await PID(), await SiblingPID());\n',
  );
  const analyzed = Promise.withResolvers<void>();
  let edit = true;
  const builder = await context({
    absWorkingDir: directory,
    bundle: true,
    entryPoints: ["entry.ts"],
    format: "esm",
    outdir: "bundle",
    platform: "node",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "edit-between-imports",
        setup(plugin) {
          plugin.onResolve({ filter: /^go-mapper-worker:/ }, () => {
            analyzed.resolve();
          });
          plugin.onLoad({ filter: /helper\.go$/ }, async () => {
            if (!edit) {
              return;
            }
            await analyzed.promise;
            await put("helper.go", helper() + "\nfunc Before() int32 { return 1 }\n");
            edit = false;
          });
        },
      },
      goModulePlugin(),
    ],
  });
  try {
    await expect(builder.rebuild().then(() => undefined)).rejects.toThrow(
      /Go sources changed (between imports|while building)/,
    );
    const result = await builder.rebuild();
    expect(result.outputFiles.filter((file) => /[/\\]worker-/.test(file.path))).toHaveLength(1);
  } finally {
    await builder.dispose();
  }
});
