import { expect, test } from "vitest";
import { goProject } from "../../support/go-project.js";
import { runNode } from "../../support/process.js";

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

test.each(["", "-tags=fast"])("development selects GOFLAGS=%s once per process", async (flags) => {
  const { directory, put } = await taggedPackage();
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { PID, Value } from "./api.go";

const initial = process.env.GOFLAGS;
const expected = initial ? 42n : "normal";
process.env.GOFLAGS = initial ? "" : "-tags=fast";
assert.equal(await Value(), expected);
const worker = await PID();
process.env.GOFLAGS = initial;
assert.equal(await Value(), expected);
assert.equal(await PID(), worker);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "entry.ts"], {
    cwd: directory,
    env: { ...process.env, GOFLAGS: flags, GOENV: "off" },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("the editor picks up changed build tags only after a restart", async () => {
  const { directory, put } = await taggedPackage();
  const analyzer = new URL(
    "../../../packages/go-content-mapper/dist/content-mapper/analyzer.js",
    import.meta.url,
  );
  await put(
    "check.mjs",
    `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startAnalyzer } from ${JSON.stringify(analyzer.href)};

const api = readFileSync("api.go", "utf8");
const session = startAnalyzer();
try {
  const saved = await session.transform("api.go", api);
  console.log(saved.text);
  process.env.GOFLAGS = process.env.GOFLAGS ? "" : "-tags=fast";
  assert.deepEqual(await session.transform("api.go", api), saved);
} finally {
  session.close();
}
`,
  );
  for (const flags of ["", "-tags=fast"]) {
    const result = runNode(["check.mjs"], {
      cwd: directory,
      env: { ...process.env, GOFLAGS: flags, GOENV: "off" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain(flags ? "int64" : "Value(): globalThis.Promise<string>");
  }
});
