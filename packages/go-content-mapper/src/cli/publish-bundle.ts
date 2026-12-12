import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { OutputFile } from "esbuild";

const marker = ".go-mapper-build";
const workerAsset = /^worker-[A-Z0-9]{8}(?:\.exe)?$/;
const legacyWorker = /^worker-[a-f0-9]{64}(?:\.exe)?$/;

async function hasPreviousBundle(directory: string) {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return false;
  const occupied = () =>
    new Error(`Bundle output contains files Go Content Mapper does not manage: ${directory}`);
  if (!info.isDirectory()) throw occupied();
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length === 0) return true;
  const names = entries.map((entry) => entry.name);
  if (!names.includes("app.mjs") || entries.some((entry) => !entry.isFile())) throw occupied();

  const assets = names.filter((name) => name !== "app.mjs" && name !== marker);
  if (names.includes(marker)) {
    if (
      assets.every((name) => workerAsset.test(name)) &&
      (await readFile(join(directory, marker), "utf8")) === "go-content-mapper\n"
    )
      return true;
  } else if (assets.length > 0 && assets.every((name) => legacyWorker.test(name))) {
    const app = await readFile(join(directory, "app.mjs"), "utf8");
    if (assets.some((name) => app.includes(JSON.stringify("./" + name)))) {
      for (const name of assets) {
        const digest = createHash("sha256")
          .update(await readFile(join(directory, name)))
          .digest("hex");
        if (name.slice("worker-".length, "worker-".length + digest.length) !== digest) throw occupied();
      }
      return true;
    }
  }
  throw occupied();
}

export async function publishBundle(outDir: string, files: readonly OutputFile[]) {
  if (outDir === dirname(outDir)) throw new Error("Bundle output cannot be a filesystem root");
  const outputs = files.map((file) => ({ name: relative(outDir, file.path), bytes: file.contents }));
  if (
    !outputs.some(({ name }) => name === "app.mjs") ||
    outputs.some(({ name }) => name !== "app.mjs" && !workerAsset.test(name))
  ) {
    throw new Error("Unexpected application bundle outputs");
  }

  await mkdir(dirname(outDir), { recursive: true });
  const parent = await realpath(dirname(outDir));
  const destination = join(parent, basename(outDir));
  const lock = destination + ".go-mapper-lock";
  const scratch = await mkdtemp(join(parent, ".go-mapper-"));
  const next = join(scratch, "next");
  const previous = join(scratch, "previous");
  let keepPrevious = false;

  try {
    await mkdir(next);
    for (const { name, bytes } of outputs) {
      await writeFile(join(next, name), bytes, { mode: name === "app.mjs" ? 0o644 : 0o755 });
    }
    await writeFile(join(next, marker), "go-content-mapper\n");

    await mkdir(lock).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw new Error("Another Go bundle is publishing to " + destination);
      throw error;
    });
    try {
      const replacing = await hasPreviousBundle(destination);
      if (replacing) await rename(destination, previous);
      try {
        await rename(next, destination);
      } catch (error) {
        if (replacing) {
          try {
            await rename(previous, destination);
          } catch (restoreError) {
            keepPrevious = true;
            throw new AggregateError([error, restoreError], "Previous bundle retained at " + previous);
          }
        }
        throw error;
      }
    } finally {
      await rmdir(lock);
    }
  } finally {
    if (!keepPrevious) await rm(scratch, { recursive: true, force: true });
  }
}
