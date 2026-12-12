import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AnalyzedModule, Transport } from "../../contract.js";
import { analyze } from "../../compiler/analyze.js";
import { buildWorker } from "../../compiler/worker-build.js";
import type { WorkerArtifact } from "../../compiler/worker-build.js";
import { packageStamp } from "../../compiler/sources.js";
import { connectClient } from "../../runtime/transports/connect.js";
import { jsonClient } from "../../runtime/transports/json.js";
import { prepareArguments } from "../../runtime/values.js";
import { invokeWorker, startWorker } from "../../runtime/worker-process.js";
import type { ClientFactory, WorkerSession } from "../../runtime/worker-process.js";

interface Revision {
  stamp: string;
  module: AnalyzedModule;
  transport: Transport;
  active: number;
  retired: boolean;
  signatures: Map<string, AnalyzedModule["signatures"][number]>;
  artifact?: Promise<WorkerArtifact>;
  session?: Promise<WorkerSession>;
}

const packages = new Map<string, Revision>();
const revisions = new Set<Revision>();

function makeRevision(stamp: string, module: AnalyzedModule, transport: Transport): Revision {
  const revision: Revision = {
    stamp, module, transport, active: 0, retired: false,
    signatures: new Map(module.signatures.map((item) => [item.name, item])),
  };
  revisions.add(revision);
  return revision;
}

function getSession(revision: Revision): Promise<WorkerSession> {
  if (revision.session) return revision.session;
  const { module, transport } = revision;
  const forget = () => {
    if (revision.session === opening) revision.session = undefined;
  };
  revision.artifact ??= buildWorker(module.worker, transport).catch((error) => {
    revision.artifact = undefined;
    throw error;
  });
  const createClient: ClientFactory = transport === "connect" ? (...options) => connectClient(module, ...options) : jsonClient;
  const opening = revision.artifact.then((artifact) => startWorker(artifact.binary, createClient, forget));
  revision.session = opening;
  opening.catch(forget);
  return opening;
}

async function dispose(revision: Revision) {
  if (!revisions.delete(revision)) return;
  const session = await revision.session?.catch(() => undefined);
  if (session) await session.stop();
  const artifact = await revision.artifact?.catch(() => undefined);
  if (artifact) await artifact.remove();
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

export function bind({ path, stamp, module, transport }: {
  path: string;
  stamp: string;
  module: AnalyzedModule;
  transport: Transport;
}) {
  const file = realpathSync(path);
  const key = JSON.stringify([dirname(file), module.package, transport]);
  if (!packages.has(key)) packages.set(key, makeRevision(stamp, module, transport));

  const current = () => {
    const nextStamp = packageStamp(file);
    const previous = packages.get(key);
    if (previous?.stamp === nextStamp) return previous;
    const updated = analyze(file, { runtime: true, transport });
    const revision = makeRevision(nextStamp, updated, transport);
    packages.set(key, revision);
    if (previous) retire(previous);
    return revision;
  };

  const call = async (name: string, args: readonly unknown[]) => {
    const revision = current();
    const signature = revision.signatures.get(name);
    if (!signature || resolve(signature.file) !== file) throw new Error("Go export changed: " + name);
    const inputs = prepareArguments(signature, args);
    revision.active += 1;
    try {
      return await invokeWorker(await getSession(revision), signature, inputs);
    } finally {
      revision.active -= 1;
      if (revision.retired) retire(revision);
    }
  };

  call.measureStartup = async () => {
    const revision = current();
    const session = await getSession(revision);
    const artifact = await revision.artifact;
    if (!artifact) throw new Error("Missing Go worker build");
    const { buildMs, binaryBytes } = artifact;
    return { buildMs, startupMs: session.startupMs, binaryBytes };
  };
  return call;
}
