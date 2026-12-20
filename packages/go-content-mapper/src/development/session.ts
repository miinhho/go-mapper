import { dirname, resolve } from "node:path";
import { analyzeForWatch, type FailedAnalysis, type RuntimeRevision } from "../compiler/analyze.js";
import { createWatcher } from "./watch.js";
import { StaleRevisionError, buildWorker, type WorkerArtifact } from "../compiler/worker-build.js";
import type { WorkerDefaults } from "../settings.js";
import { bindCalls, callSignal, createWorker, isIterator, withAbort } from "../runtime/worker-session.js";
import type { Observer } from "../runtime/subscription.js";

interface SessionOptions {
  defaults(): WorkerDefaults;
  checkConstants?(file: string, digest?: string): void;
  invalidate?(directory: string): void;
}

export function createDevelopmentSession(options: SessionOptions) {
  const watcher = createWatcher();

  const packages = new Map<string, WatchedPackage>();
  // Replaced workers remain reachable until their calls finish and cleanup settles.
  const revisions = new Set<Revision>();
  let generation = 0;
  let waiting = 0;
  let closed = false;
  const builds = new Map<string, Promise<WorkerArtifact>>();

  // A dependency change can arrive during a build. Queue the next revision
  // behind that build without blocking unrelated packages.
  async function compile(directory: string, analysis: RuntimeRevision, revision: Revision) {
    const previous = builds.get(directory);
    const start = async () => {
      if (packages.get(directory)?.revision !== revision) {
        throw new StaleRevisionError("Go sources changed before building " + analysis.file);
      }
      const artifact = await buildWorker(analysis);
      // An edit followed by a revert can leave both compiler snapshots identical
      // even when the compiler read the intermediate source.
      if (packages.get(directory)?.revision !== revision) {
        await artifact.remove();
        throw new StaleRevisionError("Go sources changed while building " + analysis.file);
      }
      return artifact;
    };
    const pending = previous ? previous.then(start, start) : start();
    builds.set(directory, pending);
    try {
      return await pending;
    } finally {
      if (builds.get(directory) === pending) {
        builds.delete(directory);
      }
    }
  }

  // Constants and failed imports need invalidation even without an executable.
  class WatchedPackage {
    readonly directory: string;
    private readonly watch: ReturnType<typeof watcher.watchRevision>;
    ready?: Promise<void | Error>;
    revision?: Revision;

    constructor(readonly analysis: RuntimeRevision | FailedAnalysis) {
      const { file, stamp } = analysis;
      this.directory = dirname(file);
      if ("module" in analysis) {
        options.checkConstants?.(file, analysis.module.constantDigest);
      }
      const input =
        "module" in analysis ? { file, stamp, dependencies: analysis.module.dependencies } : analysis;
      this.watch = watcher.watchRevision(input, () => this.invalidate());
      this.ready = this.watch.ready.then((error) => {
        if (error) {
          return error;
        }
        this.ready = undefined;
      });
    }

    invalidate() {
      // A compiler and a delayed watch event can report the same edit.
      if (packages.get(this.directory) !== this) {
        return;
      }
      packages.delete(this.directory);
      this.watch.cancel();
      this.revision?.retire();
      options.invalidate?.(this.directory);
    }
  }

  class Revision {
    private readonly worker: ReturnType<typeof createWorker>;
    staleBuild?: StaleRevisionError;
    private readonly exports: Map<string, { file: string; iterator: boolean }>;
    private artifact?: Promise<WorkerArtifact>;
    active = 0;
    private retired = false;
    private closing?: Promise<void>;

    constructor(owner: WatchedPackage, analysis: RuntimeRevision) {
      const { directory } = owner;
      const { module } = analysis;
      this.exports = new Map(
        module.signatures.map((item) => [
          item.name,
          { file: resolve(item.file), iterator: isIterator(item) },
        ]),
      );

      this.worker = createWorker(
        async () => {
          this.artifact ??= compile(directory, analysis, this).catch((error) => {
            if (error instanceof StaleRevisionError) {
              this.staleBuild = error;
              owner.invalidate();
            }
            this.artifact = undefined;
            throw error;
          });
          return (await this.artifact).binary;
        },
        module,
        undefined,
        options.defaults(),
        () => this.acquire(),
      );
      revisions.add(this);
    }

    call(file: string, name: string, args: readonly unknown[], observer?: Observer) {
      const current = this.exports.get(name);
      if (current?.file !== file || current.iterator !== (observer !== undefined)) {
        throw new Error("Go export changed: " + name);
      }

      return this.worker.call(name, args, observer);
    }

    async measureStartup() {
      const release = this.acquire();
      try {
        const session = await this.worker.start();
        const artifact = await this.artifact;
        if (!artifact) {
          throw new Error("Missing Go worker build");
        }

        const { buildMs, binaryBytes } = artifact;
        return { buildMs, startupMs: session.startupMs, binaryBytes };
      } finally {
        release();
      }
    }

    private acquire() {
      this.active++;
      return () => {
        this.active--;
        this.closeIfIdle();
      };
    }

    retire() {
      this.retired = true;
      this.closeIfIdle();
    }

    private closeIfIdle() {
      if (this.retired && this.active === 0) {
        this.close().catch((error) => process.emitWarning(error));
      }
    }

    close() {
      this.closing ??= this.dispose().finally(() => revisions.delete(this));
      return this.closing;
    }

    private async dispose() {
      await this.worker.stop();
      const artifact = await this.artifact?.catch(() => undefined);
      await artifact?.remove();
    }
  }

  async function withRevision<T>(
    directory: string,
    file: string,
    run: (revision: Revision) => Promise<T>,
    observer?: Observer,
  ): Promise<T> {
    const epoch = generation;
    for (let attempt = 0; attempt < 3; attempt++) {
      const cached = packages.get(directory);
      // Failed analysis can omit a missing dependency from the watch graph.
      // Share pending repairs, but recheck settled failures on the next call.
      const current =
        cached && ("module" in cached.analysis || (cached.ready && cached.analysis.file === file))
          ? cached
          : register(analyzeForWatch(file));
      if (current.ready) {
        const ready = current.ready;
        const signal = callSignal(observer);
        let error: void | Error;
        waiting++;
        try {
          error = signal ? await withAbort(signal, () => ready) : await ready;
        } finally {
          waiting--;
        }
        if (error) {
          current.invalidate();
          throw error;
        }
        if (epoch !== generation) {
          throw new Error("Go worker has been closed");
        }
        if (packages.get(directory) !== current) {
          continue;
        }
      }
      if ("diagnostic" in current.analysis) {
        throw new Error(current.analysis.diagnostic);
      }
      const revision = (current.revision ??= new Revision(current, current.analysis));
      try {
        return await run(revision);
      } catch (error) {
        // Only a stale build is safe to retry. User code, including
        // callbacks, may already have committed side effects after dispatch.
        if (attempt === 2 || epoch !== generation || !revision.staleBuild || error !== revision.staleBuild) {
          throw error;
        }
      }
    }
    throw new Error("Go sources changed while preparing " + file);
  }

  function resetIfIdle() {
    // Another beforeExit listener may already be dispatching a call or
    // waiting for the watcher's initial revision check.
    if (waiting) {
      return;
    }
    for (const revision of revisions) {
      if (revision.active) {
        return;
      }
    }
    return reset();
  }

  async function reset() {
    generation++;
    packages.clear();
    await Promise.all([...Array.from(revisions, (revision) => revision.close()), watcher.closeWatcher()]);
  }

  function register(analysis: RuntimeRevision | FailedAnalysis) {
    if (closed) {
      throw new Error("Go worker has been closed");
    }
    const directory = dirname(analysis.file);
    const previous = packages.get(directory);
    // An excluded sibling can fail to load without changing the active package.
    // Keep a usable revision for that stamp, but replace a failed one on success.
    if (
      previous?.analysis.stamp === analysis.stamp &&
      ("module" in previous.analysis || "diagnostic" in analysis)
    ) {
      return previous;
    }
    previous?.invalidate();
    const current = new WatchedPackage(analysis);
    packages.set(directory, current);
    return current;
  }

  function calls({ file, module }: RuntimeRevision) {
    const directory = dirname(file);

    // An unread iterator can outlive a reload. Select its revision on the first next().
    const call = bindCalls(module, (name, args, observer) => {
      if (closed) {
        throw new Error("Go worker has been closed");
      }
      return withRevision(directory, file, (revision) => revision.call(file, name, args, observer), observer);
    });
    return Object.assign(call, {
      measureStartup: () => withRevision(directory, file, (revision) => revision.measureStartup()),
    });
  }

  function bind(analysis: RuntimeRevision) {
    register(analysis);
    return calls(analysis);
  }

  async function prepare(file: string) {
    const epoch = generation;
    for (let attempt = 0; attempt < 3; attempt++) {
      const analysis = analyzeForWatch(file);
      const current = register(analysis);
      const error = await current.ready;
      if (epoch !== generation) {
        throw new Error("Go worker has been closed");
      }
      if (error) {
        current.invalidate();
        throw "diagnostic" in analysis ? new Error(analysis.diagnostic, { cause: error }) : error;
      }
      // A fix saved before the watch was installed must not become a cached error.
      if (packages.get(current.directory) !== current) {
        continue;
      }
      if ("diagnostic" in analysis) {
        throw new Error(analysis.diagnostic);
      }
      return { module: analysis.module, call: analysis.module.names.length ? calls(analysis) : undefined };
    }
    throw new Error("Go sources changed while preparing " + file);
  }

  function close() {
    closed = true;
    return reset();
  }
  return { bind, prepare, close, reset, resetIfIdle, watcher };
}
