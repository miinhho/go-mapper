import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

const marker = "manifest.json";
const format = "go-content-mapper/2";
const asset = /^(?:register\.mjs|[a-f0-9]{64}\.mjs|worker-[a-f0-9]{64}(?:\.exe)?)$/;

async function previousBuild(directory: string) {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  if (!info) {
    return false;
  }

  const occupied = new Error("Refusing to replace unmanaged Go output in " + directory);
  if (!info.isDirectory()) {
    throw occupied;
  }

  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some((entry) => !entry.isFile()) || !entries.some((entry) => entry.name === marker)) {
    throw occupied;
  }

  const result = JSON.parse(await readFile(join(directory, marker), "utf8"));
  if (result?.format === "go-content-mapper/1") {
    throw new Error(
      "Legacy Go build. Clean the output and re-emit JavaScript before running go-mapper build.",
    );
  }
  if (result?.format !== format || !result.hashes) {
    throw occupied;
  }

  for (const { name } of entries) {
    if (
      name !== marker &&
      (!asset.test(name) || result.hashes[name] !== digest(await readFile(join(directory, name))))
    ) {
      throw occupied;
    }
  }

  return true;
}

async function stageAssets(next: string, assets: Map<string, Buffer>) {
  await mkdir(next);
  const hashes: Record<string, string> = {};

  for (const [name, data] of assets) {
    if (!asset.test(name)) {
      throw new Error("Invalid Go asset " + name);
    }
    hashes[name] = digest(data);
    await writeFile(join(next, name), data, { mode: name.startsWith("worker-") ? 0o755 : 0o644 });
  }

  await writeFile(join(next, marker), JSON.stringify({ format, hashes }));
}

// Keep staging and rollback inside the mapper's lock, never touch app files.
export async function publishProject(out: string, assets: Map<string, Buffer>) {
  const directory = join(out, ".go");
  const lock = join(out, ".go-mapper-lock");
  await mkdir(lock);
  const next = join(lock, "next");
  const backup = join(lock, "previous");
  let recover = false;

  try {
    const previous = await previousBuild(directory);
    if (assets.size) {
      await stageAssets(next, assets);
    }
    if (previous) {
      await rename(directory, backup);
    }

    try {
      if (assets.size) {
        await rename(next, directory);
      }
    } catch (error) {
      if (previous) {
        try {
          await rename(backup, directory);
        } catch (rollback) {
          recover = true;
          throw new AggregateError([error, rollback], "Previous files retained at " + lock);
        }
      }

      throw error;
    }
  } finally {
    if (!recover) {
      await rm(lock, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
