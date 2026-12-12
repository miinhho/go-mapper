import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { onTestFinished } from "vitest";
import { root } from "./process.js";

export async function goProject({ lifecycle = false } = {}) {
  const directory = await mkdtemp(join(root, "tests", "fixture-"));
  const files = new Set<string>();
  const folders = new Set<string>();
  const put = async (name: string, content: string) => {
    const file = join(directory, name);
    const folder = dirname(file);
    if (folder !== directory) {
      await mkdir(folder, { recursive: true });
      for (let parent = folder; parent !== directory; parent = dirname(parent)) folders.add(parent);
    }
    files.add(file);
    await writeFile(file, content);
  };
  onTestFinished(async () => {
    for (const file of files) await rm(file, { force: true });
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) await rmdir(folder);
    await rmdir(directory);
  });
  await put(
    "tsconfig.json",
    JSON.stringify({
      extends: "../../tsconfig.json",
      include: ["entry.ts"],
      exclude: [],
      contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    }),
  );
  const fixture = join(root, "tests", "fixtures", "lifecycle");
  const api = await readFile(join(fixture, "api.go"), "utf8");
  const initial = await readFile(join(fixture, "helper.go"), "utf8");
  const helper = (type = "int32") => initial.replace("Number = int32", `Number = ${type}`);
  await put(
    "entry.ts",
    'import { Echo } from "./api.go";\nconst output: number = await Echo(10);\nconsole.log(output);\n',
  );
  await put("api.go", api);
  await put("helper.go", initial);
  if (lifecycle) await put("run.ts", await readFile(join(fixture, "run.ts"), "utf8"));
  return {
    directory,
    importPath: "github.com/miinhho/go-mapper/tests/" + basename(directory),
    put,
    api,
    helper,
  };
}

export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  description: string,
  timeout = 40_000,
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}
