import { projectSettings } from "../../project/settings.js";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { analyzeRevision, type RuntimeRevision } from "../../compiler/analyze.js";
import { watchRevision, closeWatcher } from "./watch.js";
import { StaleRevisionError, buildWorker, type WorkerArtifact } from "../../compiler/worker-build.js";
import type { RuntimeMetadata } from "../../contract.js";
import { bindCalls, callSignal, createWorker, isIterator, withAbort } from "../../runtime/worker-session.js";
import type { Observer } from "../../runtime/subscription.js";
import { checkConstants } from "./constants.js";

const packages = new Map<string, Revision>();
// Replaced workers remain reachable until their calls finish and cleanup settles.
const revisions = new Set<Revision>();
let generation = 0;
const builds = new Map<string, Promise<WorkerArtifact>>();

// A dependency change can arrive during a build. Queue the next revision
// behind that build without blocking unrelated packages.
async function compile(directory: string, analysis: RuntimeRevision, revision: Revision) {
  const previous = builds.get(directory);
  const start = async () => {
    if (packages.get(directory) !== revision) {
      throw new StaleRevisionError("Go sources changed before building " + analysis.file);
    }
    const artifact = await buildWorker(analysis);
    // An edit followed by a revert can leave both compiler snapshots identical
    // even when the compiler read the intermediate source.
    if (packages.get(directory) !== revision) {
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

class Revision {
  private readonly worker: ReturnType<typeof createWorker>;
  private readonly watch: ReturnType<typeof watchRevision>;
  ready?: Promise<void | Error>;
  staleBuild?: StaleRevisionError;
  private readonly exports: Map<string, { file: string; iterator: boolean }>;
  private artifact?: Promise<WorkerArtifact>;
  private active = 0;
  private retired = false;
  private closing?: Promise<void>;

  constructor(analysis: RuntimeRevision) {
    const { file, module } = analysis;
    const directory = dirname(file);
    checkConstants(file, module.constantDigest);
    this.exports = new Map(
      module.signatures.map((item) => [item.name, { file: resolve(item.file), iterator: isIterator(item) }]),
    );

    this.worker = createWorker(
      async () => {
        this.artifact ??= compile(directory, analysis, this).catch((error) => {
          if (error instanceof StaleRevisionError) {
            this.staleBuild = error;
            this.retire(directory);
          }
          this.artifact = undefined;
          throw error;
        });
        return (await this.artifact).binary;
      },
      module,
      undefined,
      projectSettings(process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd()).worker,
      () => this.acquire(),
    );
    this.watch = watchRevision(analysis, () => this.retire(directory));
    // Registration can fail before the first call. Surface it to that caller.
    this.ready = this.watch.ready.then((error) => {
      if (error) {
        return error;
      }
      this.ready = undefined;
    });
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

  retire(directory: string) {
    if (packages.get(directory) === this) {
      packages.delete(directory);
    }
    this.watch.cancel();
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
    this.watch.cancel();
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
    let revision = packages.get(directory);
    if (!revision) {
      revision = new Revision(analyzeRevision(file));
      packages.set(directory, revision);
    }
    if (revision.ready) {
      const ready = revision.ready;
      const signal = callSignal(observer);
      const error = signal ? await withAbort(signal, () => ready) : await ready;
      if (error) {
        revision.retire(directory);
        throw error;
      }
      if (epoch !== generation) {
        throw new Error("Go worker has been closed");
      }
      if (packages.get(directory) !== revision) {
        continue;
      }
    }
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

export async function closeWorkers() {
  generation++;
  packages.clear();
  await Promise.all([...Array.from(revisions, (revision) => revision.close()), closeWatcher()]);
}

process.on("beforeExit", () => {
  closeWorkers().catch((error) => process.emitWarning(error));
});

export function bind({ path, stamp, module }: { path: string; stamp: string; module: RuntimeMetadata }) {
  const file = realpathSync(path);
  const directory = dirname(file);
  if (!packages.has(directory)) {
    packages.set(directory, new Revision({ file, module, stamp }));
  }

  // An unread iterator can outlive a reload. Select its revision on the first next().
  const call = bindCalls(module, (name, args, observer) =>
    withRevision(directory, file, (revision) => revision.call(file, name, args, observer), observer),
  );
  return Object.assign(call, {
    measureStartup: () => withRevision(directory, file, (revision) => revision.measureStartup()),
  });
}
