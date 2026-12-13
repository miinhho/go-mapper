import { lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "../prebuilt.js";

export async function existingFiles(directory: string, occupied: Error) {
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

export async function verifyAssets(directory: string, names: string[], hashes: unknown, occupied: Error) {
  if (!hashes || typeof hashes !== "object" || Array.isArray(hashes)) {
    throw occupied;
  }

  for (const name of names) {
    const expected = (hashes as Record<string, unknown>)[name];
    if (typeof expected !== "string" || expected !== digest(await readFile(join(directory, name)))) {
      throw occupied;
    }
  }
}

export async function stageAssets(
  directory: string,
  assets: ReadonlyMap<string, Uint8Array>,
  marker: string,
  format: string,
) {
  await mkdir(directory);
  const hashes: Record<string, string> = {};

  for (const [name, bytes] of assets) {
    hashes[name] = digest(bytes);
    await writeFile(join(directory, name), bytes, { mode: name.startsWith("worker-") ? 0o755 : 0o644 });
  }

  await writeFile(join(directory, marker), JSON.stringify({ format, hashes }));
}

export class RestoreError extends AggregateError {}

// A failed restore leaves the backup inside the lock for manual recovery.
export async function install(next: string, destination: string, previous: string | undefined) {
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
        throw new RestoreError([error, restoreError], "Previous bundle retained at " + previous);
      }
    }

    throw error;
  }
}
