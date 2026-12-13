import { startAnalyzer } from "./analyzer.js";
import { watchGoSources } from "./project.js";
import { readMessages, writeMessage } from "./framing.js";

let session: ReturnType<typeof startAnalyzer> | undefined;

function closeSession() {
  session?.close();
  session = undefined;
}

async function transform({ fileName, content }: { fileName: string; content: string }) {
  try {
    session ??= startAnalyzer();
    const result = await session.transform(fileName, content);
    if ("error" in result) {
      return diagnostic(result.error);
    }

    return { extension: ".ts", text: result.text, mappings: result.mappings };
  } catch (error) {
    closeSession();
    return diagnostic(error instanceof Error ? error.message : String(error));
  }
}

function diagnostic(messageText: string) {
  return {
    extension: ".ts",
    text: "export {};\n",
    diagnostics: [{ code: 1, start: 0, length: 0, messageText }],
  };
}

type Request = {
  id?: string | number;
} & (
  | { method: "initialize" | "closeProject" }
  | { method: "openProject"; params: { configFileName?: string } }
  | { method: "transform"; params: { fileName: string; content: string } }
);

async function respond(message: unknown) {
  const request = message as Request;
  if (request.method === "closeProject") {
    closeSession();
  }
  if (request.id === undefined) {
    return;
  }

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
        return writeMessage(process.stdout, { ...response, result: await transform(request.params) });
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

let pending = Promise.resolve();
readMessages(process.stdin, (message) => {
  pending = pending.then(() => respond(message));
});
process.stdin.on("end", () => {
  void pending.finally(closeSession);
});
