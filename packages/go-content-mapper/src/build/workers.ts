import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AnalyzedRevision } from "../compiler/analyze.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildWorker } from "../compiler/worker-build.js";
import type { WorkerModule } from "../contract.js";

// Construct one registry per build, including each esbuild watch revision.
export class WorkerBuild {
  private readonly revisions = new Map<string, AnalyzedRevision>();
  register(revision: AnalyzedRevision) {
    const { file, module } = revision;
    const key = JSON.stringify([dirname(file), module.package]);
    const id = createHash("sha256").update(key).digest("hex");
    const previous = this.revisions.get(id);
    if (previous && previous.stamp !== revision.stamp) {
      throw new Error("Go sources changed between imports of " + previous.file + " and " + file);
    }
    if (!previous) {
      this.revisions.set(id, revision);
    }

    return id;
  }
  async compile(id: string) {
    const revision = this.revisions.get(id);
    if (!revision) {
      throw new Error("Missing Go worker asset " + id);
    }

    const artifact = await buildWorker(revision, { trimpath: true });

    try {
      return await readFile(artifact.binary);
    } finally {
      await artifact.remove();
    }
  }
}

export function prebuiltSource({ module }: AnalyzedRevision, imports: string, binaryExpression: string) {
  const metadata: WorkerModule = {
    rules: module.rules,
    schema: module.schema,
    signatures: module.signatures.map(({ name, params, variadic, result }) => ({
      name,
      params,
      variadic,
      result,
    })),
  };
  return moduleSource(module, {
    imports,
    expression: `bindPrebuilt(new globalThis.URL(${binaryExpression}, import.meta.url), ${JSON.stringify(metadata)})`,
  });
}
