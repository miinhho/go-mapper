import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { analyzeRevision, checkRevision, type AnalyzedRevision } from "../compiler/analyze.js";
import { moduleSource } from "../binding/module-source.js";
import { buildGroup } from "../compiler/worker-build.js";
import { executable } from "../compiler/workspace.js";
import { digest } from "../digest.js";
import { workerProtocol, type PrebuiltModule } from "../contract.js";
import type { WorkerDefaults } from "../settings.js";

type WorkerReference = { kind: "relative"; path: string } | { kind: "asset"; specifier: string };

export type LinkWorker = (worker: {
  id: string;
  extension: string;
}) => WorkerReference | Promise<WorkerReference>;

interface Binding {
  revision: AnalyzedRevision;
  id: string;
  offset: number;
}

export class WorkerBuild {
  private readonly bindings = new Map<string, Binding>();
  private readonly groups = new Map<string, AnalyzedRevision[]>();

  constructor(
    private readonly settings: { isolate: ReadonlySet<string>; worker: WorkerDefaults },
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
      const revision = analyzeRevision(file);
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

  async module(path: string, link: LinkWorker) {
    const binding = this.bindings.get(realpathSync(path));
    if (!binding) {
      throw new Error("Go import missing from the worker build graph: " + path);
    }
    const { revision, id, offset } = binding;
    checkRevision(revision);
    const { module } = revision;
    const watchFiles = [...module.watchFiles];
    if (revision.file !== path) {
      watchFiles.push(path);
    }
    const contents = module.names.length
      ? prebuiltSource(revision, await link({ id, extension: executable }), offset, this.settings.worker)
      : moduleSource(module);
    return { contents, watchFiles, watchDirs: module.watchDirs };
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

function prebuiltSource(
  { module }: AnalyzedRevision,
  reference: WorkerReference,
  offset: number,
  defaults: WorkerDefaults,
) {
  const imports =
    reference.kind === "asset"
      ? 'import { bindBundled as bindPrebuilt } from "#go-mapper/bundled";\nimport binary from ' +
        JSON.stringify(reference.specifier) +
        ";"
      : 'import { bindPrebuilt } from "go-content-mapper/runtime";';
  const binaryExpression = reference.kind === "asset" ? "binary" : JSON.stringify(reference.path);
  const metadata: PrebuiltModule = {
    protocol: workerProtocol,
    rules: module.rules,
    schema: module.schema,
    signatures: module.signatures.map(({ file: _file, ...signature }) => signature),
  };
  return moduleSource(module, {
    imports,
    expression: `bindPrebuilt(new globalThis.URL(${binaryExpression}, import.meta.url), ${JSON.stringify(metadata)}, ${offset}, ${JSON.stringify(defaults)})`,
  });
}
