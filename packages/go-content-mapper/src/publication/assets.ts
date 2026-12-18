import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { digest } from "../digest.js";
import { cleanup, withPublicationLock } from "./publication-lock.js";

async function existingFiles(directory: string, occupied: Error) {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  if (!info) {
    return undefined;
  }

  if (!info.isDirectory()) {
    throw occupied;
  }

  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some((entry) => !entry.isFile())) {
    throw occupied;
  }

  return entries.map((entry) => entry.name);
}

export interface OutputFormat {
  marker: string;
  format: string;
  occupied(directory: string): string;
  valid(names: string[]): boolean;
  allowEmpty?: boolean;
}

// Validate the directory before opening individual files. Callers can consume the
// checked bytes without re-reading a file that may have changed since verification.
export async function openOutput(directory: string, policy: OutputFormat) {
  const occupied = new Error(policy.occupied(directory));
  const files = await existingFiles(directory, occupied);
  if (!files) {
    return undefined;
  }
  if (!files.length && policy.allowEmpty) {
    return new Map<string, string>();
  }
  if (!files.includes(policy.marker)) {
    throw occupied;
  }

  const text = await readFile(join(directory, policy.marker), "utf8");
  let manifest: { format?: unknown; hashes?: unknown } | null;
  try {
    manifest = JSON.parse(text);
  } catch (cause) {
    throw new Error(occupied.message, { cause });
  }
  const hashes = manifest?.hashes;
  if (manifest?.format !== policy.format || !hashes || typeof hashes !== "object" || Array.isArray(hashes)) {
    throw occupied;
  }
  const names = files.filter((name) => name !== policy.marker);
  const recorded = Object.keys(hashes);
  if (recorded.length !== names.length || !policy.valid(names)) {
    const present = new Set(names);
    const missing = recorded.find((name) => !present.has(name));
    if (missing) {
      throw new Error(occupied.message + " (missing " + missing + ")");
    }
    throw occupied;
  }
  const expectedHashes = new Map<string, string>();
  for (const name of names) {
    const expected = (hashes as Record<string, unknown>)[name];
    if (typeof expected !== "string") {
      throw occupied;
    }
    expectedHashes.set(name, expected);
  }
  return expectedHashes;
}

export async function readAsset(directory: string, policy: OutputFormat, name: string, hash: string) {
  const contents = await readFile(join(directory, name));
  if (digest(contents) !== hash) {
    throw new Error(policy.occupied(directory) + " (unexpected contents of " + name + ")");
  }
  return contents;
}

async function verify(directory: string, policy: OutputFormat) {
  const hashes = await openOutput(directory, policy);
  if (!hashes) {
    return false;
  }
  for (const [name, hash] of hashes) {
    await readAsset(directory, policy, name, hash);
  }
  return true;
}

export interface Asset {
  contents: Uint8Array;
  executable: boolean;
}

async function stageAssets(
  directory: string,
  assets: ReadonlyMap<string, Asset>,
  marker: string,
  format: string,
) {
  await mkdir(directory);
  const hashes: Record<string, string> = {};

  for (const [name, { contents, executable }] of assets) {
    hashes[name] = digest(contents);
    await writeFile(join(directory, name), contents, { mode: executable ? 0o755 : 0o644 });
  }

  await writeFile(join(directory, marker), JSON.stringify({ format, hashes }));
}

// A failed restore leaves the backup inside the lock for manual recovery.
async function install(next: string, destination: string, previous: string | undefined) {
  if (previous) {
    await rename(destination, previous);
  }

  try {
    await rename(next, destination);
  } catch (error) {
    if (previous) {
      try {
        await rename(previous, destination);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], "Previous Go output retained at " + previous);
      }
    }

    throw error;
  }
}

interface Publication extends OutputFormat {
  destination: string;
  lock: string;
}

async function recover(publication: Publication, previous: string, scratch: string) {
  const { destination, marker } = publication;
  try {
    if (!(await verify(previous, publication))) {
      return;
    }
    if (!(await verify(destination, publication))) {
      await rename(previous, destination);
      return;
    }

    // An empty directory is a valid bundle target but cannot supersede a backup.
    if (!(await readdir(destination)).includes(marker)) {
      throw new Error("Output directory is empty, manual recovery required");
    }

    await rename(previous, join(scratch, "superseded"));
  } catch (error) {
    throw new Error(
      `Go output needs manual recovery. Inspect ${previous} and ${destination}: ${String(error)}`,
      { cause: error },
    );
  }
}

export async function publishAssets(publication: Publication, assets: ReadonlyMap<string, Asset>) {
  const { destination, lock, marker, format } = publication;
  // Stage outside the lock so a dead publisher leaves only its token and backup inside.
  const scratch = await mkdtemp(join(dirname(destination), ".go-mapper-"));
  const next = join(scratch, "next");

  try {
    if (assets.size) {
      await stageAssets(next, assets, marker, format);
    }

    await withPublicationLock(lock, async (previous, interrupted) => {
      if (interrupted) {
        await recover(publication, previous, scratch);
      }

      const replaced = await verify(destination, publication);
      if (assets.size) {
        await install(next, destination, replaced ? previous : undefined);
      } else if (replaced) {
        // The project no longer imports Go. Only remove an owned output.
        await rename(destination, previous);
      }

      if (replaced) {
        await cleanup(previous, () => rename(previous, join(scratch, "retired")));
      }
    });
  } finally {
    await cleanup(scratch, () => rm(scratch, { recursive: true, force: true }));
  }
}
