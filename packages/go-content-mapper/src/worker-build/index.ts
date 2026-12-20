import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  analyzeBundle,
  checkRevision,
  type BundleRevision,
  type BundleFailure,
} from "../compiler/analyze.js";
import { moduleSource } from "../binding/module-source.js";
import { buildGroup } from "../compiler/worker-build.js";
import { executable } from "../compiler/workspace.js";
import { workerFile } from "./filename.js";
import { digest } from "../digest.js";
import { workerProtocol, type PrebuiltModule } from "../contract.js";
import type { WorkerDefaults } from "../settings.js";

export type { BundleFailure };

type WorkerReference = { kind: "relative"; path: string } | { kind: "asset"; specifier: string };

export type LinkWorker = (worker: {
  id: string;
  extension: string;
}) => WorkerReference | Promise<WorkerReference>;

interface Binding {
  revision: BundleRevision;
  id: string;
  offset: number;
}

// Windows loaders can expand an 8.3 path that Node preserved in the CLI's cwd.
// Canonicalize only the grouping key; bindings still use the analyzer's source path.
function packageKey(directory: string) {
  return process.platform === "win32" ? realpathSync.native(directory) : directory;
}

export class WorkerBuild {
  private readonly bindings = new Map<string, Binding>();
  private readonly groups = new Map<string, BundleRevision[]>();
  private readonly artifacts = new Map<string, Promise<{ fileName: string; contents: Uint8Array }>>();

  constructor(
    private readonly settings: { isolate: ReadonlySet<string>; worker: WorkerDefaults },
    inputs: Iterable<string | BundleRevision>,
    onFailure?: (failure: BundleFailure) => void,
  ) {
    const packages = new Map<string, Binding>();
    const isolated =
      process.platform === "win32" ? new Set(Array.from(settings.isolate, packageKey)) : settings.isolate;
    const counts = new Map<string, number>();
    // The Go dispatcher appends every method in package order, independent
    // of the order in which the bundler requests individual source files.
    const files = new Set<string>();
    const collected = new Map<string, BundleRevision>();
    for (const input of inputs) {
      if (typeof input === "string") {
        files.add(realpathSync(input));
      } else {
        checkRevision(input);
        files.add(input.file);
        collected.set(input.file, input);
      }
    }
    for (const file of [...files].sort()) {
      const revision = collected.get(file) ?? analyzeBundle(file, onFailure);
      const directory = packageKey(dirname(file));
      const previous = packages.get(directory);
      if (previous && previous.revision.stamp !== revision.stamp) {
        throw new Error("Go sources changed between imports of " + previous.revision.file + " and " + file);
      }
      const id = isolated.has(directory) ? digest(directory) : "app";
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
    const binding = this.bindings.get(path);
    if (!binding) {
      throw new Error("Go import missing from the worker build graph: " + path);
    }
    return binding;
  }

  async module(path: string, link: LinkWorker) {
    const { revision, id, offset } = this.binding(realpathSync(path));
    checkRevision(revision);
    const { module } = revision;
    const watchFiles = [...module.watchFiles];
    if (revision.file !== path) {
      watchFiles.push(path);
    }
    const contents = module.names.length
      ? prebuiltSource(
          revision,
          { ...(await link({ id, extension: executable })), offset },
          this.settings.worker,
        )
      : moduleSource(module);
    return { contents, watchFiles, watchDirs: module.watchDirs };
  }

  // File-based adapters share names and compile each group once. esbuild hashes its own assets.
  artifact(id: string) {
    let pending = this.artifacts.get(id);
    if (!pending) {
      pending = this.compile(id).then((contents) => ({
        fileName: workerFile(contents),
        contents,
      }));
      this.artifacts.set(id, pending);
    }
    return pending;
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

// A bundler may only know the chunk-relative path and dispatch offset
// during rendering. Its deferred expression supplies both together.
type BindingReference =
  | (WorkerReference & { offset: number })
  | { kind: "deferred"; runtime: string; expression: string };

export function prebuiltSource(
  { module }: BundleRevision,
  reference: BindingReference,
  defaults: WorkerDefaults,
) {
  const imports: string[] = [];
  if (reference.kind === "relative") {
    imports.push('import { bindPrebuilt } from "go-content-mapper/runtime";');
  } else {
    const runtime = reference.kind === "asset" ? "#go-mapper/bundled" : reference.runtime;
    imports.push(`import { bindBundled as bindPrebuilt } from ${JSON.stringify(runtime)};`);
    if (reference.kind === "asset") {
      imports.push(`import binary from ${JSON.stringify(reference.specifier)};`);
    } else {
      imports.push(`const { path: binary, offset } = ${reference.expression};`);
    }
  }
  const path = "path" in reference ? JSON.stringify(reference.path) : "binary";
  const offset = reference.kind === "deferred" ? "offset" : reference.offset;
  return moduleSource(module, {
    imports: imports.join("\n"),
    expression: `bindPrebuilt(new globalThis.URL(${path}, import.meta.url), ${prebuiltMetadata(module)}, ${offset}, ${JSON.stringify(defaults)})`,
  });
}

export function prebuiltMetadata(module: BundleRevision["module"]) {
  const metadata: PrebuiltModule = {
    protocol: workerProtocol,
    rules: module.rules,
    schema: module.schema,
    signatures: module.signatures.map(({ file: _file, ...signature }) => signature),
  };
  return JSON.stringify(metadata);
}
