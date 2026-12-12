import { analyze } from "../compiler/analyze.js";
import { watchGoSources } from "../compiler/sources.js";
import { readMessages, writeMessage } from "./framing.js";

function transform({ fileName, content }: { fileName: string; content: string }) {
  try {
    const { text, mappings } = analyze(fileName, { content });
    return { extension: ".ts", text, mappings };
  } catch (error) {
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
    const messageText = stderr.trim() || (error instanceof Error ? error.message : String(error));
    return {
      extension: ".ts",
      text: "export {};\n",
      diagnostics: [{ code: 1, start: 0, length: 0, messageText }],
    };
  }
}

type Request = {
  id?: string | number;
} & (
  | { method: "initialize" | "closeProject" }
  | { method: "openProject"; params: { configFileName?: string } }
  | { method: "transform"; params: { fileName: string; content: string } }
);

function respond(message: unknown) {
  const request = message as Request;
  if (request.id === undefined) return;
  const response = { jsonrpc: "2.0", id: request.id };
  try {
    switch (request.method) {
      case "initialize":
        return writeMessage(process.stdout, {
          ...response,
          result: { positionEncoding: "utf-8", diagnosticSource: "go" },
        });
      case "openProject":
        return writeMessage(process.stdout, {
          ...response,
          result: watchGoSources(request.params.configFileName),
        });
      case "closeProject":
        return writeMessage(process.stdout, { ...response, result: {} });
      case "transform":
        return writeMessage(process.stdout, { ...response, result: transform(request.params) });
      default:
        return writeMessage(process.stdout, {
          ...response,
          error: { code: -32601, message: "Unknown mapper method" },
        });
    }
  } catch (error) {
    writeMessage(process.stdout, { ...response, error: { code: -32603, message: String(error) } });
  }
}

readMessages(process.stdin, respond);
