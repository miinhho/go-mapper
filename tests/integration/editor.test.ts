import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { goProject, waitUntil } from "../support/go-project.js";
import { editor, startCompiler, stop } from "../support/tsc.js";
import type { Location } from "../support/tsc.js";

test.each([false, true])(
  "tsc watch tracks helper edits and recovery (sibling package: %s)",
  async (sibling) => {
    const { directory, app, go, put, helper } = await goProject({ sibling });
    const child = startCompiler([
      "--watch",
      "--pretty",
      "false",
      "--preserveWatchOutput",
      "--runExternalCode",
      "-p",
      join(directory, app, "tsconfig.json"),
    ]);
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    try {
      await waitUntil(() => output.includes("Found 0 errors"), "initial watch result");
      const initial = output.length;
      await put(go + "helper.go", helper("int64"));
      await waitUntil(() => /TS2345/.test(output.slice(initial)), "updated Go alias");
      const edited = output.length;
      await put(go + "helper.go", helper());
      await waitUntil(() => output.slice(edited).includes("Found 0 errors"), "recovered watch result");
    } catch (error) {
      throw new Error(`${String(error)}\n${output}`, { cause: error });
    } finally {
      await stop(child);
    }
  },
);

test.each([false, true])(
  "editor tracks saved helpers and unsaved Go overlays (sibling package: %s)",
  async (sibling) => {
    const { directory, api, app, go, entry, alias, put, helper } = await goProject({ sibling });
    const rpc = await editor();
    const uri = (file: string) => pathToFileURL(join(directory, file)).href;
    const notifyChange = () =>
      rpc.notify("workspace/didChangeWatchedFiles", { changes: [{ uri: uri(go + "helper.go"), type: 2 }] });
    const issues = async () =>
      (await rpc.diagnostics(uri(app + "entry.ts"))).map((item) => Number(item.code));
    try {
      rpc.notify("textDocument/didOpen", {
        textDocument: {
          uri: uri(app + "entry.ts"),
          languageId: "typescript",
          version: 1,
          text: entry,
        },
      });
      await waitUntil(async () => (await issues()).length === 0, "initial editor diagnostics");
      await put(go + "helper.go", helper("int64"));
      notifyChange();
      await waitUntil(async () => (await issues()).includes(2345), "saved Go signature update");
      await put(go + "helper.go", helper());
      notifyChange();
      await waitUntil(async () => (await issues()).length === 0, "cleared diagnostics");

      rpc.notify("textDocument/didOpen", {
        textDocument: { uri: uri(go + "api.go"), languageId: "go", version: 1, text: api },
      });
      rpc.notify("textDocument/didChange", {
        textDocument: { uri: uri(go + "api.go"), version: 2 },
        contentChanges: [{ text: api.replaceAll(alias, "int64") }],
      });
      await waitUntil(async () => (await issues()).includes(2345), "unsaved Go signature update");
      rpc.notify("textDocument/didClose", { textDocument: { uri: uri(go + "api.go") } });
      await waitUntil(async () => (await issues()).length === 0, "discarded Go overlay");
    } finally {
      await rpc.close();
    }
  },
);

test("named Go types and renamed fields resolve to declarations across sibling files", async () => {
  const { directory, put } = await goProject();
  const types = 'package fixture\n// 진단 결과\ntype Diagnostic struct {\n\tLine int32 `json:"line"`\n}\n';
  const entry = `import { Inspect, MapCount, NativeCount, Pass } from "./inspection.go";
import type { Diagnostic } from "./diagnostic.go";
const inferred = await Inspect();
const line: number = inferred.line;
const explicit: Diagnostic = inferred;
const count: bigint = await NativeCount(1n);
const passed: Diagnostic = await Pass(inferred);
`;
  await put("diagnostic.go", types);
  await put(
    "inspection.go",
    `package fixture

func Inspect() Diagnostic { return Diagnostic{Line: 1} }
func NativeCount(value int) int { return value }
func Pass(value Diagnostic) Diagnostic { return value }
func MapCount(value map[string]int) int { return len(value) }
`,
  );
  await put("entry.ts", entry);
  const rpc = await editor();
  const document = { uri: pathToFileURL(join(directory, "entry.ts")).href };
  const errors = async () => (await rpc.diagnostics(document.uri)).filter(({ severity }) => severity === 1);
  try {
    rpc.notify("textDocument/didOpen", {
      textDocument: { ...document, languageId: "typescript", version: 1, text: entry },
    });
    expect(await errors()).toEqual([]);

    for (const [line, spelling, originalLine, column, length] of [
      [1, "Diagnostic", 2, 5, 10],
      [3, ".line", 3, 1, 4],
    ] as const) {
      const character = entry.split("\n")[line].indexOf(spelling) + 1;
      const links = await rpc.request<Location[]>("textDocument/definition", {
        textDocument: document,
        position: { line, character },
      });
      expect(links).toHaveLength(1);
      expect(relative(join(directory, "diagnostic.go"), fileURLToPath(links[0].uri))).toBe("");
      expect(links[0].range).toEqual({
        start: { line: originalLine, character: column },
        end: { line: originalLine, character: column + length },
      });
    }

    rpc.notify("textDocument/didChange", {
      textDocument: { ...document, version: 2 },
      contentChanges: [{ text: entry + 'NativeCount(1);\nPass({line: "no"});\nMapCount({});\n' }],
    });
    const issues = await errors();
    expect(issues.map(({ code }) => Number(code))).toEqual([2345, 2322, 2349]);
    expect(issues[2].message).toMatch(/parameter value: unsupported Go type map\[string\]int/);
  } finally {
    await rpc.close();
  }
});
