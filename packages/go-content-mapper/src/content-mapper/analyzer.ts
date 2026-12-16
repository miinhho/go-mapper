import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import type { MappedModule } from "../contract.js";
import { analyzer, goEnvironment } from "../compiler/workspace.js";

export function startAnalyzer() {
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
  async function send(file: string, content?: string) {
    if (failure) {
      throw failure;
    }

    child.stdin.write(JSON.stringify({ file, content }) + "\n");
    const line = await lines.next();
    if (line.done) {
      throw failure ?? new Error("Go analyzer stopped before responding");
    }
    if (Buffer.byteLength(line.value) > 8 * 1024 * 1024) {
      throw new Error("Go analyzer output exceeds 8 MiB. Reduce exported types or split the package.");
    }

    return JSON.parse(line.value) as MappedModule | { error: string };
  }

  return {
    async transform(path: string, content: string) {
      const file = realpathSync(path);
      if (readFileSync(file, "utf8") !== content) {
        return send(file, content);
      }

      const result = await send(file);
      // A save during packages.Load must not replace the requested editor snapshot.
      return readFileSync(file, "utf8") === content ? result : send(file, content);
    },
    close() {
      child.stdin.end();
    },
  };
}
