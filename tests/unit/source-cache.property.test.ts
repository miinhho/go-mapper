import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { expect, onTestFinished, test } from "vitest";
import {
  buildWatchInputs,
  sourceStampReader,
} from "../../packages/go-content-mapper/src/compiler/sources.js";
import { sampling } from "../support/property.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "go-mapper-stamp-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const api = join(root, "api.go");
  const module = join(root, "go.mod");
  const library = join(root, "library", "sub");
  const dep = join(library, "dep.go");
  mkdirSync(library, { recursive: true });
  writeFileSync(module, "module example.org/app\ngo 1.26.0\n");
  writeFileSync(api, 'package api\nimport "C"\nimport _ "example.org/app/library/sub"\n');
  writeFileSync(dep, "package sub\n");

  const dependencies = { directories: [root, library], files: [api, dep, module], embedDirectories: [] };
  return { root, api, dependencies };
}

function contents(name: string) {
  if (name.endsWith("go.mod")) {
    return "module example.org/other\ngo 1.26.0\n";
  }
  if (name.endsWith(".go")) {
    return name.startsWith("library/") ? "package sub\n" : "package api\n";
  }
  return "\n";
}

test("a warm worker follows source additions, removals and new local module boundaries", () => {
  const { root, api, dependencies } = fixture();
  const read = sourceStampReader(api, dependencies);
  const initial = read();
  const relevant = ["library/go.mod", "library/sub/go.mod", "library/sub/more.go", "algo.sx"];
  const unrelated = ["notes.txt", "_scratch.go", ".preview.go", "demo_test.go"];
  const files = fc.constantFrom(...relevant, ...unrelated);

  fc.assert(
    fc.property(fc.array(files, { minLength: 1, maxLength: 12 }), (changes) => {
      const present = new Set<string>();
      try {
        for (const name of changes) {
          const path = join(root, name);
          if (present.delete(name)) {
            unlinkSync(path);
          } else {
            writeFileSync(path, contents(name));
            present.add(name);
          }

          const unchanged = relevant.every((candidate) => !present.has(candidate));
          expect(read() === initial).toBe(unchanged);
        }
      } finally {
        for (const name of present) {
          unlinkSync(join(root, name));
        }
      }
    }),
    { ...sampling, examples: [...relevant, ...unrelated].map((name) => [[name, name]]) },
  );
});

test("explicitly embedded files are still inputs even when ignored as source names", () => {
  const { root, api, dependencies } = fixture();
  const embedded = join(root, "_template.go");
  writeFileSync(embedded, "first");
  dependencies.files.push(embedded);
  const read = sourceStampReader(api, dependencies);
  const initial = read();
  writeFileSync(embedded, "different size");
  expect(read()).not.toBe(initial);
});

test("build watches include missing module boundaries above imported local packages", () => {
  const { root, api, dependencies } = fixture();
  const { watchFiles } = buildWatchInputs(api, dependencies);
  expect(watchFiles).toContain(join(root, "library", "go.mod"));
  expect(watchFiles).toContain(join(root, "library", "sub", "go.mod"));
});
