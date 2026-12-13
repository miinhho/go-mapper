import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../../packages/go-content-mapper/dist/compiler/analyze.js";
import { compileSignature } from "../../packages/go-content-mapper/dist/types/compile.js";
import * as go from "../../packages/go-content-mapper/dist/types/index.js";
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
  expect(text).toContain("function FileDigest(path: string): globalThis.Promise<Digest>;");
});

test("runtime analysis returns export metadata without editor declarations", () => {
  const path = join(root, "tests", "fixtures", "arithmetic", "math.go");
  const editor = analyze(path);
  const runtime = analyze(path, { runtime: true });
  expect(editor).not.toHaveProperty("rules");
  expect(runtime.names).toEqual(editor.names);
  expect(runtime.signatures.map(({ name }) => name)).toContain("Double");
  expect(runtime.schemaNs).toBeGreaterThanOrEqual(0);
  expect(runtime).not.toHaveProperty("mappings");
  expect(runtime).not.toHaveProperty("text");
});

test("standalone constructors agree with the Go analyzer at each numeric boundary", () => {
  const { rules } = analyze(join(root, "tests", "types", "batch.go"), { runtime: true });
  expect(rules.scalars.duration).toEqual(rules.scalars.int64);
  expect(rules.scalars.int).toEqual(rules.scalars.int64);
  expect(rules.scalars.uint).toEqual(rules.scalars.uint64);

  function outcome(check: () => unknown) {
    try {
      return { value: check() };
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
      return { rejected: true };
    }
  }

  const cases = [
    ...[8, 16, 32].flatMap((bits) => {
      const signed = 2 ** (bits - 1);
      return [-signed - 1, -signed, signed - 1, signed, 2 * signed - 1, 2 * signed];
    }),
    0,
    -0,
    0.1,
    1e-100,
    1e100,
    Infinity,
    NaN,
    0n,
    -1n,
    -(1n << 63n) - 1n,
    -(1n << 63n),
    (1n << 63n) - 1n,
    1n << 63n,
    (1n << 64n) - 1n,
    1n << 64n,
  ];
  for (const [name, check] of Object.entries(go)) {
    const kind = name === "byte" ? "uint8" : name === "rune" ? "int32" : name;
    const type = { kind: kind as go.NumericKind };
    const codec = compileSignature({ name, params: [type], result: type }, rules);
    for (const input of cases) {
      const expected = outcome(() => Reflect.apply(check, undefined, [input]));
      const actual = outcome(() => codec.encode([input]).arg0);
      expect(actual, name + " encoding " + String(input)).toStrictEqual(expected);
      if ("rejected" in actual) {
        continue;
      }
      expect(codec.decode(actual.value), name + " decoding " + String(input)).toBe(expected.value);
    }
  }
});
