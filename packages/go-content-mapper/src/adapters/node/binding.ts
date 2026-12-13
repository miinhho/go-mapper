import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { RuntimeMetadata, SourceDependencies } from "../../contract.js";
import { analyzeRevision } from "../../compiler/analyze.js";
import type { RuntimeRevision } from "../../compiler/analyze.js";
import { buildWorker } from "../../compiler/worker-build.js";
import type { WorkerArtifact } from "../../compiler/worker-build.js";
import { packageStamp } from "../../compiler/sources.js";
import { createWorker } from "../../runtime/worker-session.js";

interface Revision {
  stamp: string;
  dependencies: SourceDependencies;
  active: number;
  retired: boolean;
  files: Map<string, string>;
  worker: ReturnType<typeof createWorker>;
  artifact?: Promise<WorkerArtifact>;
}

const packages = new Map<string, Revision>();
const revisions = new Set<Revision>();

function makeRevision(analysis: RuntimeRevision): Revision {
  const { module, stamp } = analysis;
  const worker = createWorker(async () => {
    revision.artifact ??= buildWorker(analysis).catch((error) => {
      revision.artifact = undefined;
      throw error;
    });
    return (await revision.artifact).binary;
  }, module);
  const revision: Revision = {
    stamp,
    dependencies: module.dependencies,
    active: 0,
    retired: false,
    files: new Map(module.signatures.map((item) => [item.name, resolve(item.file)])),
    worker,
  };
  revisions.add(revision);
  return revision;
}

async function dispose(revision: Revision) {
  if (!revisions.delete(revision)) {
    return;
  }

  await revision.worker.stop();
  const artifact = await revision.artifact?.catch(() => undefined);
  if (artifact) {
    await artifact.remove();
  }
}

function retire(revision: Revision) {
  revision.retired = true;
  if (revision.active === 0) {
    dispose(revision).catch((error) => process.emitWarning(error));
  }
}

export async function closeWorkers() {
  packages.clear();
  await Promise.all([...revisions].map(dispose));
}

process.once("beforeExit", () => {
  closeWorkers().catch((error) => process.emitWarning(error));
});

export function bind({ path, stamp, module }: { path: string; stamp: string; module: RuntimeMetadata }) {
  const file = realpathSync(path);
  const key = JSON.stringify([dirname(file), module.package]);
  if (!packages.has(key)) {
    packages.set(key, makeRevision({ file, module, stamp }));
  }

  const current = () => {
    const previous = packages.get(key);
    if (previous && previous.stamp === packageStamp(file, previous.dependencies)) {
      return previous;
    }

    const updated = analyzeRevision(file, previous?.dependencies);
    const revision = makeRevision(updated);
    packages.set(key, revision);
    if (previous) {
      retire(previous);
    }

    return revision;
  };

  const call = async (name: string, args: readonly unknown[]) => {
    const revision = current();
    if (revision.files.get(name) !== file) {
      throw new Error("Go export changed: " + name);
    }

    revision.active += 1;
    try {
      return await revision.worker.call(name, args);
    } finally {
      revision.active -= 1;
      if (revision.retired) {
        retire(revision);
      }
    }
  };

  call.measureStartup = async () => {
    const revision = current();
    const session = await revision.worker.start();
    const artifact = await revision.artifact;
    if (!artifact) {
      throw new Error("Missing Go worker build");
    }

    const { buildMs, binaryBytes } = artifact;
    return { buildMs, startupMs: session.startupMs, binaryBytes };
  };
  return call;
}
