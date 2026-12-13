import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import plugin from "../../tools/oxlint.js";

function visitors(file: string) {
  const filename = resolve("packages/go-content-mapper/src", file);
  const report = vi.fn();
  const rule = plugin.rules["module-boundaries"].create({ filename, report });
  return { rule, report };
}

test("type codecs stay independent of worker and compiler modules", () => {
  const { rule, report } = visitors("types/compile.ts");
  rule.ImportDeclaration({ source: { value: "./codec.js" } });
  rule.ExportNamedDeclaration({ source: null });
  expect(report).not.toHaveBeenCalled();

  rule.ImportDeclaration({ source: { value: "../runtime/worker-process.js" } });
  rule.ImportExpression({ source: { value: "../compiler/analyze.js" } });
  rule.ExportAllDeclaration({ source: { value: "../build/project.js" } });
  expect(report).toHaveBeenCalledTimes(3);
});

test("worker sessions can use the contract and codecs without loading build tools", () => {
  const { rule, report } = visitors("runtime/worker-session.ts");
  for (const value of ["../contract.js", "../types/compile.js", "node:http", "./connect-client.js"]) {
    rule.ImportDeclaration({ source: { value } });
  }
  expect(report).not.toHaveBeenCalled();

  rule.ExportNamedDeclaration({ source: { value: "../compiler/worker-build.js" } });
  expect(report).toHaveBeenCalledOnce();
});
