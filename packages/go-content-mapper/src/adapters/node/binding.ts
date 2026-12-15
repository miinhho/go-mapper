import { projectSettings } from "../../build/settings.js";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { analyzeRevision, type RuntimeRevision } from "../../compiler/analyze.js";
import { sourceStampReader } from "../../compiler/sources.js";
import { buildWorker, type WorkerArtifact } from "../../compiler/worker-build.js";
import type { RuntimeMetadata } from "../../contract.js";
import { createWorker } from "../../runtime/worker-session.js";

const packages = new Map<string, Revision>();
// Replaced workers remain reachable until their calls finish and cleanup settles.
const revisions = new Set<Revision>();

function isIterator({ stream }: RuntimeMetadata["signatures"][number]) {
  return stream !== undefined && stream.callback === undefined;
}

class Revision {
  private readonly worker: ReturnType<typeof createWorker>;
  readonly dependencies: RuntimeMetadata["dependencies"];
  private readonly exports: Map<string, { file: string; iterator: boolean }>;
  private readonly readStamp: () => string;
  private readonly stamp: string;
  private artifact?: Promise<WorkerArtifact>;
  private active = 0;
  private retired = false;
  private closing?: Promise<void>;

  constructor(analysis: RuntimeRevision) {
    const { file, module, stamp } = analysis;
    this.dependencies = module.dependencies;
    this.readStamp = sourceStampReader(file, this.dependencies);
    this.stamp = stamp;
    this.exports = new Map(
      module.signatures.map((item) => [item.name, { file: resolve(item.file), iterator: isIterator(item) }]),
    );

    this.worker = createWorker(
      async () => {
        this.artifact ??= buildWorker(analysis).catch((error) => {
          this.artifact = undefined;
          throw error;
        });
        return (await this.artifact).binary;
      },
      module,
      undefined,
      projectSettings(process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd()).timeout,
      () => this.acquire(),
    );
    revisions.add(this);
  }

  isCurrent() {
    return this.stamp === this.readStamp();
  }

  call(file: string, name: string, args: readonly unknown[], iterator: boolean) {
    const current = this.exports.get(name);
    if (current?.file !== file || current.iterator !== iterator) {
      throw new Error("Go export changed: " + name);
    }

    return this.worker.call(name, args);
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

function currentRevision(directory: string, file: string) {
  const previous = packages.get(directory);
  if (previous?.isCurrent()) {
    return previous;
  }

  const revision = new Revision(analyzeRevision(file, previous?.dependencies));
  packages.set(directory, revision);
  previous?.retire();
  return revision;
}

export async function closeWorkers() {
  packages.clear();
  await Promise.all([...revisions].map((revision) => revision.close()));
}

process.once("beforeExit", () => {
  closeWorkers().catch((error) => process.emitWarning(error));
});

export function bind({ path, stamp, module }: { path: string; stamp: string; module: RuntimeMetadata }) {
  const file = realpathSync(path);
  // One active Go package per physical directory, even when go.mod changes its import path.
  const directory = dirname(file);
  if (!packages.has(directory)) {
    packages.set(directory, new Revision({ file, module, stamp }));
  }

  const current = () => currentRevision(directory, file);
  const iterators = new Set(module.signatures.filter(isIterator).map(({ name }) => name));
  const call = (name: string, args: readonly unknown[]) => {
    const iterator = iterators.has(name);
    try {
      return current().call(file, name, args, iterator);
    } catch (error) {
      if (iterator) {
        throw error;
      }
      return Promise.reject(error);
    }
  };
  call.measureStartup = async () => current().measureStartup();

  return call;
}
