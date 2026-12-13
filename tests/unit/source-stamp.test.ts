import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  buildWatchInputs,
  packageStamp,
  sourceStampReader,
} from "../../packages/go-content-mapper/dist/compiler/sources.js";
import { goProject } from "../support/go-project.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("build selection invalidates a warm stamp without exposing GOFLAGS in generated code", async () => {
  const { directory, put } = await goProject();
  const file = join(directory, "api.go");
  const dependencies = { directories: [directory], files: [], embedDirectories: [] };
  const read = sourceStampReader(file, dependencies);
  const env = join(directory, "user.env");
  vi.stubEnv("GOENV", env);
  vi.stubEnv("GOFLAGS", "");
  expect(buildWatchInputs(file, dependencies).watchFiles).toContain(env);
  const initial = read();
  await put("user.env", "GOFLAGS=-tags=fast\n");
  const fast = read();
  expect(fast).not.toBe(initial);

  const flags = "-tags=slow";
  vi.stubEnv("GOFLAGS", flags);
  const slow = read();
  expect(slow).not.toBe(fast);
  expect(slow).not.toContain(flags);
  expect(read()).toBe(slow);
  vi.stubEnv("GOFLAGS", "");
  expect(read()).toBe(fast);
  vi.stubEnv("GOENV", "off");
  expect(buildWatchInputs(file, dependencies).watchFiles).not.toContain(env);
});

test("explicit workspaces outside the package tree affect both stamps and watch inputs", async () => {
  const { directory, put } = await goProject({ sibling: true });
  const file = join(directory, "shared", "api.go");
  const dependencies = { directories: [join(directory, "shared")], files: [file], embedDirectories: [] };
  const workspace = join(directory, "app", "go.work");
  await put("app/go.work", "go 1.26.0\n");
  vi.stubEnv("GOWORK", workspace);

  const { watchFiles } = buildWatchInputs(file, dependencies);
  expect(watchFiles).toContain(workspace);
  expect(watchFiles).toContain(workspace + ".sum");

  const read = sourceStampReader(file, dependencies);
  const initial = read();
  await put("app/go.work", "go 1.26.0\nuse ../shared\n");
  const edited = read();
  expect(edited).not.toBe(initial);

  await put("app/go.work.sum", "updated");
  const summed = read();
  expect(summed).not.toBe(edited);

  vi.stubEnv("GOWORK", "off");
  expect(read()).not.toBe(summed);
  expect(read()).toBe(packageStamp(file, dependencies));
});

test("warm revisions discover sibling sources without reacting to unrelated writes", async () => {
  const { directory, put } = await goProject();
  const file = join(directory, "api.go");
  const dependencies = { directories: [directory], files: [file], embedDirectories: [] };
  const read = sourceStampReader(file, dependencies);
  const before = read();

  await put("notes.txt", "ignored");
  expect(read()).toBe(before);

  await put("added.go", "package fixture\n");
  expect(read()).not.toBe(before);
  expect(read()).toBe(packageStamp(file, dependencies));
});

test("the nearest module and automatic workspace shadow parent settings", async () => {
  vi.stubEnv("GOWORK", "auto");
  const { directory, put } = await goProject({ sibling: true });
  const file = join(directory, "shared", "api.go");
  const read = sourceStampReader(file, { directories: [], files: [file], embedDirectories: [] });
  await put("go.mod", "module outer");
  await put("go.work", "go 1.26.0");
  const outer = read();

  await put("shared/go.mod", "module inner");
  await put("shared/go.work", "go 1.26.0");
  const inner = read();
  expect(inner).not.toEqual(outer);
  await put("go.mod", "module outer-edited");
  await put("go.work.sum", "unrelated sum");
  expect(read()).toEqual(inner);

  await put("shared/go.work.sum", "active sum");
  expect(read()).not.toEqual(inner);
});
