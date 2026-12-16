import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { bind, closeWorkers } from "../../packages/go-content-mapper/dist/adapters/node/binding.js";
import { analyzeRevision } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { goProject, waitUntil } from "../support/go-project.js";
import { runNode } from "../support/process.js";

function childAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

test("shares, restarts, and rebuilds a Go worker", async () => {
  const { directory } = await goProject({ lifecycle: true });
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "run.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const { first, restarted, edited } = JSON.parse(result.stdout) as {
    first: number;
    restarted: number;
    edited: number;
  };
  await waitUntil(() => ![first, restarted, edited].some(childAlive), "all Go workers to exit");
});

test("concurrent development calls share one worker and repeated close releases it", async () => {
  const { directory } = await goProject();
  const path = join(directory, "api.go");
  const { module, stamp } = analyzeRevision(path);
  const call = bind({ path, module, stamp });
  try {
    for (let cycle = 0; cycle < 5; cycle++) {
      const [first, second] = await Promise.all([call("PID", []), call("PID", [])]);
      expect(first).toBe(second);
      if (typeof first !== "number" || first <= 0) {
        throw Error("Invalid worker PID");
      }
      expect(childAlive(first)).toBe(true);
      await Promise.all([closeWorkers(), closeWorkers()]);
      expect(childAlive(first)).toBe(false);
    }
  } finally {
    await closeWorkers();
  }
});

interface Integer {
  bigint: string;
}

interface Rejection {
  status: string;
  reason: string;
}

interface Observed {
  sum: number;
  overflow: number;
  quotient: number;
  double: number;
  rejections: Rejection[];
  min: Integer;
  max: Integer;
  slices: unknown[];
  shapes: unknown[];
  native: [Integer, Integer, unknown, Rejection[], unknown];
}

test("preserves integers and structured values", () => {
  const result = runNode(["--import", "go-content-mapper/register", "tests/fixtures/native.ts"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const { sum, overflow, quotient, double, rejections, min, max, slices, shapes, native } = JSON.parse(
    result.stdout,
  ) as Observed;
  expect([sum, overflow, quotient, double]).toEqual([30, -2_147_483_648, 5, 42]);
  expect(rejections).toEqual([
    { status: "rejected", reason: "argument 1 must be int32" },
    { status: "rejected", reason: "argument 1 must be int32" },
    { status: "rejected", reason: "division by zero" },
    { status: "rejected", reason: "argument 1 must be int64" },
  ]);
  expect([min, max]).toEqual([{ bigint: "-9223372036854775808" }, { bigint: "9223372036854775807" }]);
  expect(slices).toEqual([null, [], [-4, 0, 2_147_483_647]]);
  expect(shapes).toEqual(
    [
      { labels: null, counts: null, flags: null },
      { labels: [], counts: [], flags: [] },
      { labels: ["", "한글"], counts: [{ bigint: "0" }, min], flags: [false, true] },
    ].map((input) => ({
      ...input,
      items: [{ count: max, note: "" }],
      mask: [],
      ready: false,
      native: { bigint: "0" },
    })),
  );
  const [nativeMin, nativeMax, roundTrip, badInput, emptyStruct] = native;
  const largest = BigInt(nativeMax.bigint);
  expect([2147483647n, 9223372036854775807n]).toContain(largest);
  expect(BigInt(nativeMin.bigint)).toBe(-largest - 1n);
  expect(roundTrip).toEqual({
    items: [{ count: max, note: "한글" }],
    labels: [],
    counts: [min],
    flags: null,
    mask: [],
    native: nativeMax,
    ready: true,
  });
  expect(badInput).toEqual([
    { status: "rejected", reason: expect.stringMatching(/outside the range of int|must be int/) },
    { status: "rejected", reason: "native must be nonnegative" },
    { status: "rejected", reason: "argument 1.items[0].count must be int64" },
    { status: "rejected", reason: "argument 1.items[0].note is required" },
  ]);
  expect(emptyStruct).toEqual({});
});

test("reloads transitive Go sources and embedded inputs while retaining unaffected workers", async () => {
  const { directory, importPath, put } = await goProject();
  await put(
    "dep/dep.go",
    `package dep
import "${importPath}/leaf"
func Value() string { return leaf.Value() }
`,
  );
  await put(
    "leaf/leaf.go",
    `package leaf
import _ "embed"
//go:embed value.txt
var value string
func Value() string { return value }
`,
  );
  await put("leaf/value.txt", "one");
  await put("unrelated/unrelated.go", "package unrelated\n");
  await put(
    "value.go",
    `package fixture
import "${importPath}/dep"
func Message() string { return dep.Value() }
`,
  );
  await put(
    "deps.ts",
    `import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { PID } from "./api.go";
import { Message } from "./value.go";

const put = (path: string, content: string) => writeFileSync(new URL(path, import.meta.url), content);
assert.equal(await Message(), "one");
const first = await PID();
put("./unrelated/unrelated.go", "package unrelated\\nconst Value = 10\\n");
assert.equal(await PID(), first);
put("./leaf/value.txt", "second");
assert.equal(await Message(), "second");
const next = await PID();
assert.notEqual(next, first);
put("./leaf/leaf.go", 'package leaf\\nfunc Value() string { return "third" }\\n');
assert.equal(await Message(), "third");
const edited = await PID();
assert.notEqual(edited, next);
put("./leaf/value.txt", "now unused");
assert.equal(await PID(), edited);

const boundary = new URL("./leaf/go.mod",import.meta.url);
writeFileSync(boundary, "module example.org/separate\\ngo 1.26.0\\n");
try {
  await assert.rejects(Message(), /leaf/);
} finally {
  unlinkSync(boundary);
}
assert.equal(await Message(), "third");
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "deps.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("reloads signatures when source changes between analysis and module evaluation", async () => {
  const { directory, put } = await goProject();
  await put(
    "race.ts",
    `import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

let edited = false;
const hook = registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!edited && url.endsWith("/api.go")) {
      const helper = new URL("./helper.go", import.meta.url);
      writeFileSync(helper, readFileSync(helper, "utf8").replace("Number = int32", "Number = int64"));
      edited = true;
    }
    return result;
  },
});
const { Echo } = await import("./api.go");
hook.deregister();
assert.equal(edited, true);
assert.equal(await Echo(12n), 12n);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "race.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("rebuilds for files added to and removed from Go embed patterns", async () => {
  const { directory, put } = await goProject();
  await put(
    "assets.go",
    `package fixture
import (
  "embed"
  "io/fs"
)
//go:embed assets/*/images/*.txt all:tree
var embedded embed.FS
func Count(pattern string) (int32, error) {
  paths, err := fs.Glob(embedded, pattern)
  return int32(len(paths)), err
}
`,
  );
  await put("assets/first/images/original.txt", "original");
  await put("tree/.hidden/original.txt", "original");
  for (const file of ["assets/second/images/new.txt", "tree/.hidden/deep/new.txt"]) {
    await put(file, "");
    await rm(join(directory, file));
  }
  await put(
    "embed.ts",
    `import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { Count } from "./assets.go";

const wildcard = "assets/*/images/*.txt";
assert.equal(await Count(wildcard), 1);
const added = new URL("./assets/second/images/new.txt", import.meta.url);
writeFileSync(added, "added");
assert.equal(await Count(wildcard), 2);
rmSync(added);
assert.equal(await Count(wildcard), 1);

const directory = "tree/.hidden/deep/*.txt";
assert.equal(await Count(directory), 0);
writeFileSync(new URL("./tree/.hidden/deep/new.txt", import.meta.url), "added");
assert.equal(await Count(directory), 1);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "embed.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
