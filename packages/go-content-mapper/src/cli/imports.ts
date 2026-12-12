import { decode, encode } from "@jridgewell/sourcemap-codec";
import { init, parse } from "es-module-lexer";

interface Edit {
  start: number;
  end: number;
  replacement: string;
}

export async function linkImports(js: string, resolve: (name: string) => string | undefined) {
  await init;
  const edits: Edit[] = [];
  for (const { n, s, e, d } of parse(js)[0]) {
    if (!n) continue;
    const replacement = resolve(n);
    if (!replacement || replacement === n) continue;
    const start = d === -1 ? s - 1 : s;
    const end = d === -1 ? e + 1 : e;
    if (/[\r\n]/.test(js.slice(start, end))) throw new Error("Multiline Go specifiers are unsupported");
    edits.push({ start, end, replacement: JSON.stringify(replacement) });
  }
  if (!edits.length) return;
  let code = "";
  let cursor = 0;
  for (const edit of edits) {
    code += js.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  code += js.slice(cursor);

  function updateMap(json: string) {
    const map = JSON.parse(json);
    const lines = decode(map.mappings);
    // Apply from right to left so earlier thresholds still refer to original columns.
    for (const { start, end, replacement } of edits.toReversed()) {
      const line = js.slice(0, start).split("\n").length - 1;
      const column = start - js.lastIndexOf("\n", start - 1) - 1;
      const width = end - start;
      for (const segment of lines[line] ?? []) {
        if (segment[0] >= column + width) segment[0] += replacement.length - width;
        else if (segment[0] > column) segment[0] = column;
      }
    }
    map.mappings = encode(lines);
    return JSON.stringify(map);
  }
  const inline = /(\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,)([\w+/=]+)\s*$/;
  code = code.replace(
    inline,
    (_, header: string, data: string) =>
      header + Buffer.from(updateMap(Buffer.from(data, "base64").toString())).toString("base64"),
  );
  return { code, updateMap };
}
