import { goEnvironment } from "../compiler/workspace.js";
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

async function dispatch(request: Request) {
  switch (request.method) {
    case "initialize":
      return { positionEncoding: "utf-8", diagnosticSource: "go" };
    case "openProject":
      return watchGoSources(request.params.configFileName, goEnvironment());
    case "closeProject":
      return {};
    case "transform":
      return transform(request.params);
  }
}

async function respond(message: unknown) {
  const request = message as Request;
  // closeProject may also arrive as a notification.
  if (request.method === "closeProject") {
    closeSession();
  }
  if (request.id === undefined) {
    return;
  }

  const response = { jsonrpc: "2.0", id: request.id };
  try {
    const result = await dispatch(request);
    if (result === undefined) {
      writeMessage(process.stdout, {
        ...response,
        error: { code: -32601, message: "Unknown mapper method" },
      });
      return;
    }

    writeMessage(process.stdout, { ...response, result });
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
