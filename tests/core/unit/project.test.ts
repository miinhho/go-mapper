import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { watchGoSources } from "../../../packages/go-content-mapper/src/content-mapper/project.js";

async function project() {
  const directory = await mkdtemp(join(tmpdir(), "mapper-watch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const put = async (name: string, source: string) => {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, source);
    return file;
  };
  const config = await put("app/tsconfig.json", "{}");
  const watch = (env?: NodeJS.ProcessEnv) => watchGoSources(config, env);
  return { directory, put, watch };
}

test("project identity reflects the build flags selected at startup", async () => {
  const { watch } = await project();
  const original = watch();
  const tagged = watch({ GOFLAGS: "-tags=fast" });
  expect(tagged.configIdentity).not.toBe(original.configIdentity);
  expect(tagged.watchedFiles).toEqual(original.watchedFiles);
});

describe("Go dependency discovery", () => {
  test("a re-export watches only the referenced sibling package", async () => {
    const { directory, put, watch } = await project();
    const api = await put("shared/api.go", "package shared");
    const helper = await put("shared/helper.go", "package shared");
    await put("shared/nested/nested.go", "package nested");
    await put("other/api.go", "package other");
    const otherConfig = await put("other/tsconfig.json", "{}");
    await put(
      "app/exports.ts",
      ['// import "../other/api.go";', 'export { Echo } from "../shared/api.go";'].join("\n"),
    );
    const app = watch();
    const other = watchGoSources(otherConfig);
    expect(app.watchedFiles).toEqual([api, helper]);
    expect(other.watchedFiles).toEqual([join(directory, "other", "api.go")]);
    await rename(helper, join(directory, "shared", "renamed.go"));
    const renamed = watch();
    expect(renamed.configIdentity).not.toBe(app.configIdentity);
    await put("shared/renamed.go", "package shared\ntype Number = int64");
    expect(watch().configIdentity).not.toBe(renamed.configIdentity);
    expect(watchGoSources(otherConfig)).toEqual(other);
  });

  test("project scans skip dependencies, hidden directories and Go test data", async () => {
    const { put, watch } = await project();
    const source = await put("app/src/api.go", "package api");
    const mod = await put("app/go.mod", "module example.org/app");
    for (const dir of ["node_modules", "vendor", "testdata", ".cache"]) {
      await put("app/" + dir + "/other.go", "package other");
    }
    expect(watch().watchedFiles).toEqual([mod, source]);
  });

  test("missing Go files and TypeScript imports do not add sibling packages", async () => {
    const { put, watch } = await project();
    await put("other/api.go", "package other");
    await put("other/helper.ts", "export {};");
    await put("app/entry.ts", 'import "../other/helper.ts";\nimport "../other/missing.go";');
    expect(watch().watchedFiles).toEqual([]);
  });

  test("an interpolated template does not hide a later Go import", async () => {
    const { put, watch } = await project();
    const api = await put("shared/api.go", "package shared");
    await put(
      "app/entry.ts",
      'const label = `hello ${name}`;\nconst load = () => import("../shared/api.go");',
    );
    expect(watch().watchedFiles).toEqual([api]);
  });
});

test("project identity tracks an explicit workspace outside the project", async () => {
  const { put, watch } = await project();
  const work = await put("custom.work", "go 1.26.0\n");
  const env = { GOWORK: work };
  expect(watch(env).watchedFiles).toEqual([work]);
  await put("custom.work.sum", "initial");
  const initial = watch(env);
  expect(initial.watchedFiles).toEqual([work, work + ".sum"]);

  await put("custom.work.sum", "changed");
  expect(watch(env).configIdentity).not.toEqual(initial.configIdentity);
});
