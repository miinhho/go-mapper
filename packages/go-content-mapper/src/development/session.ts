import { dirname, resolve } from "node:path";
import { analyzeRevision, type AnalyzedRevision, type RuntimeRevision } from "../compiler/analyze.js";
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

  // A package may only export constants. Keep its subscription independent
  // of whether any call has needed an executable yet.
  class WatchedPackage {
    readonly directory: string;
    private readonly watch: ReturnType<typeof watcher.watchRevision>;
    ready?: Promise<void | Error>;
    revision?: Revision;

    constructor(readonly analysis: RuntimeRevision) {
      this.directory = dirname(analysis.file);
      options.checkConstants?.(analysis.file, analysis.module.constantDigest);
      this.watch = watcher.watchRevision(analysis, () => this.invalidate());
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
    private active = 0;
    private retired = false;
    private closing?: Promise<void>;

    constructor(owner: WatchedPackage) {
      const { analysis, directory } = owner;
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
      const current = packages.get(directory) ?? register(analyzeRevision(file));
      if (current.ready) {
        const ready = current.ready;
        const signal = callSignal(observer);
        const error = signal ? await withAbort(signal, () => ready) : await ready;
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
      const revision = (current.revision ??= new Revision(current));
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

  async function reset() {
    generation++;
    packages.clear();
    await Promise.all([...Array.from(revisions, (revision) => revision.close()), watcher.closeWatcher()]);
  }

  function register(analysis: RuntimeRevision) {
    if (closed) {
      throw new Error("Go worker has been closed");
    }
    const directory = dirname(analysis.file);
    const previous = packages.get(directory);
    if (previous?.analysis.stamp === analysis.stamp) {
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

  // SSR must watch even a constants-only package before caching its exports.
  async function prepare(analysis: AnalyzedRevision) {
    const current = register(analysis);
    const error = await current.ready;
    if (error) {
      current.invalidate();
      throw error;
    }
    if (packages.get(current.directory) !== current) {
      throw new Error("Go sources changed while preparing " + analysis.file);
    }
    return analysis.module.names.length ? calls(analysis) : undefined;
  }

  function close() {
    closed = true;
    return reset();
  }
  return { bind, prepare, close, reset, watcher };
}
