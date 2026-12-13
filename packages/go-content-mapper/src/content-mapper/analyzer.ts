import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { MappedModule } from "../contract.js";
import { buildSelection, packageStamp } from "../compiler/sources.js";
import { analyzer, goEnvironment } from "../compiler/workspace.js";

function editorRequest(path: string, content: string) {
  const file = realpathSync(path);
  if (readFileSync(file, "utf8") !== content) {
    return { file, content };
  }

  const directory = dirname(file);
  const stamp = packageStamp(file, { directories: [directory], files: [], embedDirectories: [] });
  const revision = createHash("sha256").update(stamp).digest("hex");
  return { file, revision };
}

function openAnalyzer() {
  const child = spawn(analyzer(), ["--editor"], {
    env: goEnvironment(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  let failure: Error | undefined;
  const fail = (error: Error) => {
    failure ??= error;
    child.kill();
  };
  child.on("error", fail);
  child.stdin.on("error", fail);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  async function send(input: ReturnType<typeof editorRequest>) {
    if (failure) {
      throw failure;
    }

    child.stdin.write(JSON.stringify(input) + "\n");
    const line = await lines.next();
    if (line.done) {
      throw failure ?? new Error("Go analyzer stopped before responding");
    }
    if (Buffer.byteLength(line.value) > 8 * 1024 * 1024) {
      throw new Error("Go analyzer output exceeds 8 MiB. Reduce exported types or split the package.");
    }

    return JSON.parse(line.value) as MappedModule | { error: string };
  }

  return { send, close: () => child.stdin.end() };
}

// The mapper serializes transforms. A child inherits its build flags at
// spawn, so invalidating its cached declarations alone cannot change tags.
export function startAnalyzer() {
  let selection = buildSelection();
  let session = openAnalyzer();

  return {
    async transform(file: string, content: string) {
      const current = buildSelection();
      if (current !== selection) {
        session.close();
        session = openAnalyzer();
        selection = current;
      }

      const input = editorRequest(file, content);
      const result = await session.send(input);
      // A save during packages.Load must not replace the requested editor snapshot.
      if (input.revision && readFileSync(input.file, "utf8") !== content) {
        return session.send({ file: input.file, content });
      }

      return result;
    },
    close() {
      session.close();
    },
  };
}
