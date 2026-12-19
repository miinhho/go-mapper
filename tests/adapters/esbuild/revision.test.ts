import { context } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";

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
