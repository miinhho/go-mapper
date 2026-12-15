import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { build as bundle } from "esbuild";
import { goModulePlugin } from "go-content-mapper/esbuild";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { runNode } from "../support/process.js";

test("a typed constant can identify a record in a streamed map", async () => {
  const { put, tsc, dev } = await consumer();
  await put(
    "src/tree.go",
    `package tree
import ("encoding/json"; "iter")

type UserID int64
const Root UserID = 9007199254740993
type Node struct {
  Children map[UserID]*Node
  Metadata any
  Document json.RawMessage
}

func Nodes(root Node, visit func(UserID, Node)) iter.Seq[Node] {
  return func(yield func(Node) bool) { visit(Root, root); yield(root) }
}
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Root, Nodes, type Node, type UserID } from "./tree.go";
import type { FromGo } from "go-content-mapper/types";

const leaf = { Children: null, Metadata: null, Document: null };
const tree = {
  Children: new Map([[Root, leaf]]),
  Metadata: { count: 3.5 },
  Document: new TextEncoder().encode(" [1.000] "),
};
let count = 0;
const visits: FromGo<Node>[] = [];
for await (const node of Nodes(tree, (id: FromGo<UserID>, value) => {
  assert.equal(id, Root);
  visits.push(value);
})) {
  assert.deepEqual(visits, [node]);
  assert.deepEqual(node, tree);
  assert.deepEqual(node.Children?.get(Root), leaf);
  count++;
}
console.log(count);`,
  );
  tsc();
  expect(dev()).toBe("1");
});

test("constant-only imports work without a worker and refresh on rebuild", async () => {
  const { directory, put, run, tsc, dev, build } = await consumer();
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import * as status from "./status.go";
const first: 0 = status.Pending;
const second: 1 = status.Active;
const max: 18446744073709551615n = status.Max;
const next: status.State = 42;
const label: status.Label = "custom";
export const state = status.Active;
assert.equal(first, 0);
assert.equal(second, 1);
assert.equal(max, 18446744073709551615n);
assert.equal("private" in status, false);
assert.equal(status.Escaped, "a\\"b\\nc");
assert.match(status.Unknown.unsupportedGoExport, /unsupported/);
console.log(status.Current);`,
  );
  for (const current of ["pending", "active"]) {
    await put(
      "src/status.go",
      `package status
type State int32
type Label string
const (
  Pending State = iota
  Active
  private
)
const Max uint64 = 1<<64 - 1
const Current Label = "${current}"
const Escaped = "a\\"b\\nc"
const Unknown = 1i
`,
    );
    tsc("--declaration");
    expect(dev()).toBe(current);
    build();
    const files = await readdir(join(directory, "dist/.go"));
    expect(files.some((file) => file.startsWith("worker-"))).toBe(false);
    expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe(current);
    await bundle({
      absWorkingDir: directory,
      entryPoints: ["src/main.ts"],
      platform: "node",
      format: "esm",
      bundle: true,
      outdir: "bundle",
      plugins: [goModulePlugin()],
    });
    expect(await readdir(join(directory, "bundle"))).toEqual(["main.js"]);
    expect(run(["bundle/main.js"])).toBe(current);
  }
});

test("a single worker rejects constants changed by its own module requirements", async () => {
  const { directory, mod, put } = await consumer();
  await put(
    "go.mod",
    mod +
      `require golang.org/x/mod v0.0.0
replace golang.org/x/mod v0.0.0 => ./original
replace golang.org/x/mod => ./upgraded
`,
  );
  for (const version of ["original", "upgraded"]) {
    await put(version + "/go.mod", "module golang.org/x/mod\ngo 1.26.0\n");
    await put(version + "/version.go", `package mod\nconst Version = "${version}"\n`);
  }
  await put(
    "src/api.go",
    `package api
import "golang.org/x/mod"
const Version = mod.Version
func Read() string { return Version }
`,
  );
  await put(
    "src/main.ts",
    `import assert from "node:assert/strict";
import { Version, Read } from "./api.go";
assert.equal(Version, "original");
await Read();`,
  );
  const result = runNode(["--import", "go-content-mapper/register", "src/main.ts"], { cwd: directory });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("constant exports changed for example.org/service/src");
});
