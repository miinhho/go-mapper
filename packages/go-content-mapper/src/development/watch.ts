import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { Socket } from "node:net";
import { createInterface } from "node:readline";
import type { FailedAnalysis, WatchInput } from "../compiler/analyze.js";
import { analyzer, goEnvironment } from "../compiler/workspace.js";

interface Subscription {
  invalidate(): void;
  emptyFiles?: string[];
  timer?: NodeJS.Timeout;
  ready?: (error?: Error) => void;
}

function emptyGoSource(file: string) {
  try {
    return file.endsWith(".go") && statSync(file).size === 0;
  } catch {
    // Keep the analyzer diagnostic if a source disappeared or cannot be read.
    return false;
  }
}

export function createWatcher() {
  let watcher: ReturnType<typeof launch> | undefined;
  const closing = new Set<Promise<void>>();

  // One analyzer owns the dependency graph watches for all development packages.
  // The first scan covers edits between ESM analysis and evaluation. Once a
  // package is ready, only changes cross this pipe.
  function launch() {
    const child = spawn(analyzer(), ["--watch"], {
      env: goEnvironment(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const { stdin, stdout } = child;
    child.unref();
    if (stdin instanceof Socket) {
      stdin.unref();
    }
    const lines = createInterface({ input: stdout });
    let next = 0;
    let pending = 0;
    let stopped = false;
    const subscriptions = new Map<number, Subscription>();
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        stop();
        resolve();
      });
    });

    function settle(entry: Subscription, error?: Error) {
      if (entry.ready) {
        clearTimeout(entry.timer);
        entry.ready(error);
        entry.ready = undefined;
        if (--pending === 0 && stdout instanceof Socket) {
          stdout.unref();
        }
      }
    }

    function stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      watcher = undefined;
      for (const entry of subscriptions.values()) {
        entry.invalidate();
        settle(entry);
      }
      subscriptions.clear();
      child.ref();
      stdin.end();
      closing.add(closed);
      void closed.then(() => closing.delete(closed));
    }

    function fail() {
      stop();
      child.kill();
    }

    child.once("error", fail);
    stdin.on("error", fail);
    lines.on("error", fail);
    lines.on("close", stop);
    lines.on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        fail();
        return;
      }
      if (!Number.isSafeInteger(message?.id)) {
        fail();
        return;
      }
      const entry = subscriptions.get(message.id);
      if (!entry) {
        return;
      }
      // An in-place save may leave a Go source empty between truncate and write.
      // Let the next invalidation wake all callers before reporting the error.
      const { emptyFiles } = entry;
      if (message.ready && emptyFiles?.length) {
        entry.timer = setTimeout(() => {
          // The write can finish before its notification reaches Node.
          // Invalidate once for all waiters before releasing the diagnostic.
          if (emptyFiles.some((file) => !emptyGoSource(file))) {
            entry.invalidate();
          }
          settle(entry);
        }, 300);
        return;
      }
      if (!message.ready) {
        subscriptions.delete(message.id);
        if (entry.ready && typeof message.error === "string") {
          settle(entry, new Error(message.error));
          return;
        }
        entry.invalidate();
      }
      settle(entry);
    });

    function watch(input: WatchInput | FailedAnalysis, invalidate: () => void) {
      const { file, stamp, dependencies } = input;
      const id = ++next;
      const ready = Promise.withResolvers<void | Error>();
      const entry: Subscription = { invalidate, ready: ready.resolve };
      if ("diagnostic" in input) {
        entry.emptyFiles = [...new Set([file, ...(dependencies?.files ?? [])])].filter(emptyGoSource);
      }
      subscriptions.set(id, entry);
      if (pending++ === 0 && stdout instanceof Socket) {
        stdout.ref();
      }
      stdin.write(JSON.stringify({ id, file, dependencies, stamp }) + "\n");
      return {
        ready: ready.promise,
        cancel() {
          if (!stopped && subscriptions.delete(id)) {
            settle(entry);
            stdin.write(JSON.stringify({ id }) + "\n");
          }
        },
      };
    }

    return { watch, stop };
  }

  function watchRevision(revision: WatchInput | FailedAnalysis, invalidate: () => void) {
    watcher ??= launch();
    return watcher.watch(revision, invalidate);
  }

  async function closeWatcher() {
    watcher?.stop();
    await Promise.all(closing);
  }
  return { watchRevision, closeWatcher };
}
