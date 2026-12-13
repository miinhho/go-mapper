import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { matchesGlob } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { readMessages, writeMessage } from "../../packages/go-content-mapper/dist/content-mapper/framing.js";
import { compiler, root } from "./process.js";

export function startCompiler(args: string[]) {
  return spawn(process.execPath, [compiler, ...args], { cwd: root, windowsHide: true });
}

export async function stop(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const closed = once(child, "close");
  child.kill();
  await closed;
}

interface Watcher {
  globPattern: string;
  kind?: number;
}

interface Packet {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { message: string };
  params?: {
    items?: unknown[];
    registrations?: { id: string; method: string; registerOptions?: { watchers?: Watcher[] } }[];
    // The LSP wire name is misspelled in the protocol.
    unregisterations?: { id: string }[];
  };
}

interface Position {
  line: number;
  character: number;
}

export interface Location {
  uri: string;
  range: { start: Position; end: Position };
}

export interface Diagnostic {
  code: number;
  message: string;
  severity?: number;
}

export async function editor() {
  const child = startCompiler(["--lsp", "--stdio"]);
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let nextId = 0;
  const watchers = new Map<string, Watcher[]>();
  const pending = new Map<number, (message: Packet) => void>();
  const send = (message: object) => writeMessage(child.stdin, { jsonrpc: "2.0", ...message });
  readMessages(child.stdout, (packet) => {
    const message = packet as Packet;
    if (message.id === undefined) {
      return;
    }
    if (message.method === "client/registerCapability") {
      for (const registration of message.params?.registrations ?? []) {
        if (registration.method === "workspace/didChangeWatchedFiles") {
          watchers.set(registration.id, registration.registerOptions?.watchers ?? []);
        }
      }
    } else if (message.method === "client/unregisterCapability") {
      for (const { id } of message.params?.unregisterations ?? []) {
        watchers.delete(id);
      }
    }
    if (message.method) {
      const result =
        message.method === "workspace/configuration" ? (message.params?.items?.map(() => null) ?? []) : null;
      send({ id: message.id, result });
    } else {
      pending.get(message.id)?.(message);
    }
  });
  const notify = (method: string, params: object) => send({ method, params });
  const request = <T = unknown>(method: string, params?: object): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`LSP did not answer ${method}\n${stderr}`));
      }, 20_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        pending.delete(id);
        if (message.error) {
          reject(new Error(message.error.message));
        } else {
          resolve(message.result as T);
        }
      });
      send({ id, method, params });
    });

  try {
    const rootUri = pathToFileURL(process.env.TEST_TMPDIR ?? root).href;
    await request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "go-mapper" }],
      capabilities: { workspace: { didChangeWatchedFiles: { dynamicRegistration: true } } },
      initializationOptions: { runExternalCode: true },
    });
    notify("initialized", {});
  } catch (error) {
    await stop(child);
    throw error;
  }
  return {
    notify,
    request,
    watchesChanges(file: string) {
      return [...watchers.values()].some((group) =>
        group.some(({ globPattern, kind = 7 }) => (kind & 2) !== 0 && matchesGlob(file, globPattern)),
      );
    },
    async diagnostics(uri: string) {
      return (await request<{ items: Diagnostic[] }>("textDocument/diagnostic", { textDocument: { uri } }))
        .items;
    },
    async close() {
      try {
        await request("shutdown");
        notify("exit", {});
      } finally {
        await stop(child);
      }
    },
  };
}
