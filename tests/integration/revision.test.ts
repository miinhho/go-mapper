import { join } from "node:path";
import { context } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

test("rejects a cold worker built from changed Go sources and recovers on the next call", async () => {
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
await assert.rejects(pending.then((value) => assert.fail("unexpected value " + value)), /Go sources changed/);
assert.equal(await Value(), 4294967297n);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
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
      /Go sources changed between imports/,
    );
    const result = await builder.rebuild();
    expect(result.outputFiles.filter((file) => /[/\\]worker-/.test(file.path))).toHaveLength(1);
  } finally {
    await builder.dispose();
  }
});
