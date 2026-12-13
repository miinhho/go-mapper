import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { goProject } from "../support/go-project.js";
import { root, runNode } from "../support/process.js";

const file = join(root, "tests", "fixtures", "files", "digest.go");

function repeated(levels: number) {
  const lines = ["package files", "type T0 int32"];
  for (let i = 1; i <= levels; i++) {
    lines.push(`type T${i} struct { Left, Right T${i - 1} }`);
  }
  lines.push(`func Echo(x T${levels}) T${levels} { return x }`);
  return lines.join("\n");
}

test("reuses repeated structures in the generated worker and descriptor", async () => {
  const content = repeated(11);
  expect(analyze(file, { content }).text).toContain("function Echo(x: T11Input): globalThis.Promise<T11>");
  const smaller = analyze(file, { content: repeated(6), runtime: true });
  const runtime = analyze(file, { content, runtime: true });
  expect(runtime.names).toContain("Echo");
  expect(runtime.worker.length).toBeLessThan(2 * smaller.worker.length);
  expect(runtime.schema.length).toBeLessThan(2 * smaller.schema.length);
  expect(Buffer.byteLength(JSON.stringify(runtime))).toBeLessThan(1024 * 1024);

  const { directory, put } = await goProject();
  await put("tree/tree.go", content);
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { Echo } from "./tree/tree.go";
let leaf = 0;
function branch(depth) {
  return depth === 0 ? leaf++ : { Left: branch(depth-1), Right: branch(depth-1) };
}
const tree = branch(11);
assert.deepEqual(await Echo(tree), tree);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("bounds repeated trees and distinguishes recursive types in both analysis modes", () => {
  const recursive =
    "package files\ntype Tree struct { Children []Tree }\nfunc Echo(x Tree) Tree { return x }";
  for (const runtime of [false, true]) {
    const large = analyze(file, { content: repeated(13), runtime });
    expect(large.unsupported?.[0]?.reason).toContain("expanded values");
    const cycle = analyze(file, { content: recursive, runtime });
    expect(cycle.unsupported?.[0]?.reason).toContain("recursive Go type");
  }
});

test("populated maps round-trip at the analyzer nesting boundary", async () => {
  const { directory, put } = await goProject();
  const depth = 127; // The int32 leaf occupies level 128.
  await put(
    "tree/tree.go",
    `package tree

type Before ${"map[string]".repeat(49)}int32
type After map[string]Before
type Nested ${"map[string]".repeat(depth)}int32

func Echo49(value Before) Before {return value}
func Echo50(value After) After {return value}

func Echo(value Nested) (Nested, bool) { return value, value != nil }
`,
  );
  await put(
    "entry.ts",
    `import assert from "node:assert/strict";
import { Echo, Echo49, Echo50 } from "./tree/tree.go";
let value = 42;
for (let i = 0; i < ${depth}; i++) {
  value = { [i]: value };
  if (i === 48) { assert.deepEqual(await Echo49(value), value); }
  if (i === 49) { assert.deepEqual(await Echo50(value), value); }
}
assert.deepEqual(await Echo(value), [value, true]);
`,
  );
  const result = runNode(["--import", "go-content-mapper/register", join(directory, "entry.ts")]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
