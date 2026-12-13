import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { onTestFinished } from "vitest";
import { root } from "./process.js";

export async function goProject({ lifecycle = false, sibling = false } = {}) {
  // A shared go.mod can change mid-build when another fixture starts.
  const workspace = await mkdtemp(join(process.env.TEST_TMPDIR ?? tmpdir(), "mapper-project-"));
  const modules = join(workspace, "node_modules");
  await symlink(join(root, "node_modules"), modules, "junction");
  onTestFinished(async () => {
    await unlink(modules);
    await rm(workspace, { recursive: true, force: true, maxRetries: 4 });
  });

  for (const file of ["package.json", "tsconfig.json", "go.mod", "go.sum"]) {
    await writeFile(join(workspace, file), await readFile(join(root, file)));
  }

  await mkdir(join(workspace, "tests"));
  const directory = await mkdtemp(join(workspace, "tests", "fixture-"));
  const put = async (name: string, content: string) => {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  };

  const app = sibling ? "app/" : "";
  const go = sibling ? "shared/" : "";
  await put(
    app + "tsconfig.json",
    JSON.stringify({
      extends: sibling ? "../../../tsconfig.json" : "../../tsconfig.json",
      include: ["entry.ts"],
      exclude: [],
      contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
    }),
  );
  const fixture = join(root, "tests", "fixtures", "lifecycle");
  // Private aliases are inlined, so the generated API has no import of helper.go.
  const alias = sibling ? "numberAlias" : "Number";
  const api = (await readFile(join(fixture, "api.go"), "utf8")).replaceAll("Number", alias);
  const initial = await readFile(join(fixture, "helper.go"), "utf8");
  const helper = (type = "int32") => initial.replace("Number = int32", `${alias} = ${type}`);
  const specifier = sibling ? "../shared/api.go" : "./api.go";
  const entry = `import { Echo } from "${specifier}";\nconst output: number = await Echo(10);\nconsole.log(output);\n`;
  await put(app + "entry.ts", entry);
  await put(go + "api.go", api);
  await put(go + "helper.go", helper());
  if (lifecycle) {
    await put("run.ts", await readFile(join(fixture, "run.ts"), "utf8"));
  }
  return {
    workspace,
    directory,
    app,
    go,
    entry,
    alias,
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
    if (await check()) {
      return;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}
