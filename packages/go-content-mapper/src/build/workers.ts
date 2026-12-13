import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { analyzeRevision, type AnalyzedRevision } from "../compiler/analyze.js";
import { packageStamp } from "../compiler/sources.js";
import { moduleSource } from "../compiler/module-source.js";
import { buildGroup } from "../compiler/worker-build.js";
import { digest } from "../prebuilt.js";
import type { WorkerModule } from "../contract.js";
import type { projectSettings } from "./settings.js";
import type { TimeoutDefaults } from "../settings.js";

interface Binding {
  revision: AnalyzedRevision;
  id: string;
  offset: number;
}

export class WorkerBuild {
  private readonly bindings = new Map<string, Binding>();
  private readonly groups = new Map<string, AnalyzedRevision[]>();

  constructor(
    readonly settings: ReturnType<typeof projectSettings>,
    paths: Iterable<string>,
  ) {
    const packages = new Map<string, Binding>();
    const counts = new Map<string, number>();
    // The Go dispatcher appends every method in package order, independent
    // of the order in which the bundler requests individual source files.
    const files = new Set(Array.from(paths, (path) => realpathSync(path)));
    for (const file of [...files].sort()) {
      const directory = dirname(file);
      const previous = packages.get(directory);
      const revision = analyzeRevision(file, previous?.revision.module.dependencies);
      if (previous && previous.revision.stamp !== revision.stamp) {
        throw new Error("Go sources changed between imports of " + previous.revision.file + " and " + file);
      }
      const id = settings.isolate.has(directory) ? digest(directory) : "app";
      const offset = previous?.offset ?? counts.get(id) ?? 0;
      const binding = { revision, id, offset };
      this.bindings.set(file, binding);
      if (previous || !revision.module.names.length) {
        continue;
      }
      packages.set(directory, binding);
      const group = this.groups.get(id) ?? [];
      group.push(revision);
      this.groups.set(id, group);
      counts.set(id, offset + revision.module.signatures.length);
    }
  }

  binding(path: string) {
    const binding = this.bindings.get(realpathSync(path));
    if (!binding) {
      throw new Error("Go import missing from the worker build graph: " + path);
    }
    const { file, module, stamp } = binding.revision;
    if (packageStamp(file, module.dependencies) !== stamp) {
      throw new Error("Go sources changed between imports of " + file);
    }
    return binding;
  }

  async compile(id: string) {
    const group = this.groups.get(id);
    if (!group) {
      throw new Error("Missing Go worker asset " + id);
    }
    const artifact = await buildGroup(group, { trimpath: true });
    try {
      return await readFile(artifact.binary);
    } finally {
      await artifact.remove();
    }
  }
}

export function prebuiltSource(
  { module }: AnalyzedRevision,
  imports: string,
  binaryExpression: string,
  offset: number,
  defaults: TimeoutDefaults,
) {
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
    expression: `bindPrebuilt(new globalThis.URL(${binaryExpression}, import.meta.url), ${JSON.stringify(metadata)}, ${offset}, ${JSON.stringify(defaults)})`,
  });
}
