import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { compiler, root, runNode } from "../support/process.js";

test("tsc rejects invalid Go imports, arguments, return types, and structure fields", () => {
  const result = runNode([
    compiler,
    "--runExternalCode",
    "--pretty",
    "false",
    "-p",
    "tests/fixtures/tsconfig.invalid.json",
  ]);
  expect(result.status, result.stdout + result.stderr).not.toBe(0);
  for (const code of ["TS2305", "TS2345", "TS2554", "TS2322", "TS2741"]) {
    expect(result.stdout).toContain(code);
  }
  expect(result.stdout).toMatch(/Module.*has no exported member 'Double'/);
  expect(result.stdout).toContain(
    "Argument of type 'number' is not assignable to parameter of type 'bigint'",
  );
  expect(result.stdout).toMatch(/Property '"?note"?' is missing/);
  expect(result.stdout).toContain("Record<string, never>");
});

test("the Content Mapper generates named structures and parameter names", () => {
  const { text } = analyze(join(root, "tests", "fixtures", "files", "digest.go"));
  expect(text).toContain('{ "size": $go.Numeric<"int64", _$Mode>; "sha256": string; };');
  expect(text).toContain('function FileDigest(path: string): globalThis.Promise<Digest<"output">>;');
});

test("runtime analysis returns export metadata without editor declarations", () => {
  const path = join(root, "tests", "fixtures", "arithmetic", "math.go");
  const editor = analyze(path);
  const runtime = analyze(path, { runtime: true });
  expect(runtime.names).toEqual(editor.names);
  expect(runtime.signatures.map(({ name }) => name)).toContain("Double");
  expect(runtime.schemaNs).toBeGreaterThanOrEqual(0);
  expect(runtime).not.toHaveProperty("mappings");
  expect(runtime).not.toHaveProperty("text");
});
