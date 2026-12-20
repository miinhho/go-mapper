import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { goProject, waitUntil } from "../../support/go-project.js";
import { editor, startCompiler, stop } from "../../support/tsc.js";
import type { Location } from "../../support/tsc.js";

describe("tracking Go edits", () => {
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
        expect(output.slice(initial, edited)).toMatch(/entry\.ts.*TS2345/);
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
      const { workspace, directory, api, app, go, entry, alias, put, helper } = await goProject({ sibling });
      const rpc = await editor(workspace);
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
        await expect
          .poll(() => rpc.watchesChanges(join(directory, go + "helper.go")), { timeout: 10000 })
          .toBe(true);
        await put(go + "helper.go", helper("int64"));
        notifyChange();
        await expect.poll(issues, { timeout: 40_000 }).toContain(2345);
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
        await expect.poll(issues, { timeout: 40_000 }).toContain(2345);
        rpc.notify("textDocument/didClose", { textDocument: { uri: uri(go + "api.go") } });
        await waitUntil(async () => (await issues()).length === 0, "discarded Go overlay");
      } finally {
        await rpc.close();
      }
    },
  );
});

describe("Go symbol information", () => {
  test("named Go types and renamed fields resolve to declarations across sibling files", async () => {
    const { workspace, directory, put } = await goProject();
    const types = 'package fixture\n// 진단 결과\ntype Diagnostic struct {\n\tLine int32 `json:"line"`\n}\n';
    const entry = `import { Inspect, MapCount, NativeCount, Pass } from "./inspection.go";
import type { Diagnostic } from "./diagnostic.go";
import type { FromGo, int32 } from "go-content-mapper/types";
const inferred = await Inspect();
const line: number = inferred.line;
const explicit: Diagnostic = inferred;
const count: bigint = await NativeCount(1n);
const passed: FromGo<Diagnostic> = await Pass(inferred);
const lineResult: int32 = passed.line;
`;
    await put("diagnostic.go", types);
    await put(
      "inspection.go",
      `package fixture

func Inspect() Diagnostic { return Diagnostic{Line: 1} }
func NativeCount(value int) int { return value }
func Pass(value Diagnostic) Diagnostic { return value }
func MapCount(value map[float64]int) int { return len(value) }
`,
    );
    await put("entry.ts", entry);
    const rpc = await editor(workspace);
    const document = { uri: pathToFileURL(join(directory, "entry.ts")).href };
    const errors = async () => (await rpc.diagnostics(document.uri)).filter(({ severity }) => severity === 1);
    try {
      rpc.notify("textDocument/didOpen", {
        textDocument: { ...document, languageId: "typescript", version: 1, text: entry },
      });
      expect(await errors()).toEqual([]);

      for (const [line, spelling, originalLine, column, length] of [
        [1, "Diagnostic", 2, 5, 10],
        [4, ".line", 3, 1, 4],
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
      expect(issues[2].message).toContain("parameter value: unsupported map key float64");
    } finally {
      await rpc.close();
    }
  });

  test("hover shows the Go result and scalar names without exposing brand internals", async () => {
    const { workspace, directory, put } = await goProject();
    await put(
      "report.go",
      `package fixture
type State int32
const Active State = 1
func Save(s State) State { return s }
type Summary struct { Rows int32 }
type SummaryInput struct { Count uint64 }
func Analyze() Summary { return Summary{} }
func Again(s Summary) Summary { return s }
func Other() SummaryInput { return SummaryInput{} }
`,
    );
    const text = `import { Analyze, Again, Other, Save, Active } from "./report.go";
const report = await Analyze();
const rows = report.Rows;
const other = await Other();
await Again({Rows: 42});
await Again(report);
const state = await Save(Active);
console.log(rows, other.Count, state);
`;
    await put("entry.ts", text);
    const rpc = await editor(workspace);
    const textDocument = { uri: pathToFileURL(join(directory, "entry.ts")).href };
    const hover = async (line: number, name: string) => {
      const position = { line, character: text.split("\n")[line].indexOf(name) + 1 };
      const result = await rpc.request<{ contents: { value: string } }>("textDocument/hover", {
        textDocument,
        position,
      });
      return result.contents.value;
    };
    try {
      rpc.notify("textDocument/didOpen", {
        textDocument: { ...textDocument, languageId: "typescript", version: 1, text },
      });
      expect(await rpc.diagnostics(textDocument.uri)).toEqual([]);
      expect(await hover(1, "Analyze")).toContain("Promise<Summary>");
      expect(await hover(1, "report")).toBe("const report: Summary");
      expect(await hover(2, "Rows")).toMatch(/: int32$/);
      expect(await hover(2, "rows")).toBe("const rows: int32");
      expect(await hover(3, "other")).toBe("const other: SummaryInput");
      expect(await hover(4, "Again")).toContain('Again(s: import("./report.go").Summary)');
      expect(await hover(6, "state")).toBe("const state: State");
      expect(await hover(6, "Active")).toContain("const Active: Active");
    } finally {
      await rpc.close();
    }
  });
});
