import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { startAnalyzer } from "../../packages/go-content-mapper/dist/content-mapper/analyzer.js";
import { watchGoSources } from "../../packages/go-content-mapper/dist/content-mapper/project.js";
import { goProject } from "../support/go-project.js";
import { runNode } from "../support/process.js";

async function taggedPackage() {
  const { directory, put } = await goProject();
  const api = `package fixture
import "os"
func PID() int32 { return int32(os.Getpid()) }
func Value() selected { return variant }
`;
  await put("api.go", api);
  await put(
    "helper.go",
    '//go:build !fast\n\npackage fixture\ntype selected = string\nconst variant = "normal"\n',
  );
  await put("fast.go", "//go:build fast\n\npackage fixture\ntype selected = int64\nconst variant = 42\n");
  return { directory, put, api };
}

test("development calls reselect tags before the first build and after warming a worker", async () => {
  const { directory, put } = await taggedPackage();
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID, Value } from "./api.go";

process.env.GOFLAGS = "-tags=fast";
assert.equal(await Value(), 42n);
const fast = await PID();
assert.equal(await PID(), fast);

delete process.env.GOFLAGS;
assert.equal(await Value(), "normal");
const normal = await PID();
assert.notEqual(normal, fast);
assert.equal(await PID(), normal);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], {
    cwd: directory,
    env: { ...process.env, GOFLAGS: "", GOENV: "off" },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("a persistent editor session and its project identity follow tag selection", async () => {
  const { directory, api } = await taggedPackage();
  const file = join(directory, "api.go");
  const config = join(directory, "tsconfig.json");
  vi.stubEnv("GOENV", "off");
  vi.stubEnv("GOFLAGS", "");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const session = startAnalyzer();
  try {
    const original = watchGoSources(config);
    const saved = await session.transform(file, api);
    expect(saved).toMatchObject({ text: expect.stringContaining("Value(): globalThis.Promise<string>") });
    vi.stubEnv("GOFLAGS", "-tags=fast");
    expect(watchGoSources(config).configIdentity).not.toEqual(original.configIdentity);
    expect(await session.transform(file, api)).toMatchObject({ text: expect.stringContaining("int64") });
    vi.stubEnv("GOFLAGS", "");
    expect(await session.transform(file, api)).toEqual(saved);
  } finally {
    session.close();
  }
});
