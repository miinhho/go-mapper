import { join } from "node:path";
import { expect, test } from "vitest";
import { watchGoSources } from "../../packages/go-content-mapper/dist/content-mapper/project.js";
import { goProject } from "../support/go-project.js";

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
