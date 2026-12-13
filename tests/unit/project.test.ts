import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi, onTestFinished } from "vitest";
import { watchGoSources } from "../../packages/go-content-mapper/src/content-mapper/project.js";
import { goProject } from "../support/go-project.js";

test("concurrent Go projects can edit their module independently", async () => {
  const [first, second] = await Promise.all([goProject(), goProject()]);
  const moduleFile = (directory: string) => join(directory, "../../go.mod");
  expect(moduleFile(first.directory)).not.toBe(moduleFile(second.directory));
  const original = await readFile(moduleFile(second.directory), "utf8");
  await writeFile(moduleFile(first.directory), "module example.org/changed\n");
  expect(await readFile(moduleFile(second.directory), "utf8")).toBe(original);
});

test("projects watch explicit GOENV before creation and after edits", async () => {
  const { directory, put } = await goProject({ sibling: true });
  const config = join(directory, "app", "tsconfig.json");
  const env = join(directory, "user.env");
  vi.stubEnv("GOENV", env);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const initial = watchGoSources(config);
  expect(initial.watchedFiles).toContain(env);
  expect(watchGoSources().watchedFiles).toContain(env);
  await put("user.env", "GOFLAGS=-tags=fast\n");
  const created = watchGoSources(config);
  expect(created.configIdentity).not.toBe(initial.configIdentity);
  await put("user.env", "GOFLAGS=-tags=normal\n");
  expect(watchGoSources(config).configIdentity).not.toBe(created.configIdentity);

  vi.stubEnv("GOENV", "off");
  expect(watchGoSources().watchedFiles).toEqual([]);
});

test("project watches are isolated to the referenced sibling package", async () => {
  const { directory, put, helper } = await goProject({ sibling: true });
  await put("shared/nested/nested.go", "package nested");
  await put("other/api.go", "package other");
  await put("other/tsconfig.json", "{}");
  await put(
    "app/exports.ts",
    [
      '// import "../other/api.go";',
      'export { Echo } from "../shared/api.go";',
      'const load = () => import("../shared/api.go");',
    ].join("\n"),
  );
  const watch = (project: string) => watchGoSources(join(directory, project, "tsconfig.json"));
  const app = watch("app");
  const other = watch("other");
  expect(app.watchedFiles).toEqual(["api.go", "helper.go"].map((name) => join(directory, "shared", name)));
  expect(other.watchedFiles).toEqual([join(directory, "other", "api.go")]);
  await put("shared/helper.go", helper("int64"));
  expect(watch("app").configIdentity).not.toBe(app.configIdentity);
  expect(watch("other")).toEqual(other);
});

test("an interpolated template does not hide a later Go import", async () => {
  const { directory, put } = await goProject({ sibling: true });
  await put("app/entry.ts", 'const label = `hello ${name}`;\nconst load = () => import("../shared/api.go");');
  const watch = watchGoSources(join(directory, "app", "tsconfig.json"));
  expect(watch.watchedFiles).toContain(join(directory, "shared", "helper.go"));
});

test("project identity tracks an explicit workspace outside the project", async () => {
  const { directory, put } = await goProject({ sibling: true });
  const config = join(directory, "app", "tsconfig.json");
  const work = join(directory, "custom.work");
  await put("custom.work", "go 1.26.0\n");
  await put("custom.work.sum", "initial");
  vi.stubEnv("GOWORK", work);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const initial = watchGoSources(config);
  expect(initial.watchedFiles).toEqual(expect.arrayContaining([work, work + ".sum"]));

  await put("custom.work.sum", "changed");
  expect(watchGoSources(config).configIdentity).not.toEqual(initial.configIdentity);
});
