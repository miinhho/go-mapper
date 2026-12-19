import { glob, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { consumer } from "../../support/consumer.js";
import { appServer } from "../../support/app-server.js";
import { root, runNode } from "../../support/process.js";

const runtimeEnv = { NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: "" };

export { get } from "../../support/app-server.js";

export async function app() {
  const project = await consumer("next_consumer");
  const { directory, put, read } = project;
  const fixture = join(root, "tests/adapters/next/fixtures");
  for await (const file of glob("**/*.*", { cwd: fixture })) {
    await put(file.replace(/\.fixture$/, ""), await readFile(join(fixture, file), "utf8"));
  }
  const ready = basename(directory);
  await put("public/ready.txt", ready);
  const require = createRequire(join(directory, "package.json"));
  const manifest = require.resolve("next/package.json");
  const next = join(dirname(manifest), require(manifest).bin.next);
  const cli = join(directory, "node_modules/go-content-mapper/dist/cli/index.js");
  return {
    ...project,
    build(env: NodeJS.ProcessEnv = {}) {
      return runNode([cli, "next", "build"], {
        cwd: directory,
        env: { ...process.env, ...runtimeEnv, ...env },
      });
    },
    serve: appServer(ready, runtimeEnv),
    next,
    async isolateJobs() {
      const pkg = JSON.parse(await read("package.json"));
      pkg["go-content-mapper"] = { isolate: ["./go/jobs"] };
      await put("package.json", JSON.stringify(pkg));
    },
  };
}
