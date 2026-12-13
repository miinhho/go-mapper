import { createHash, randomUUID } from "node:crypto";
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
import { hostname } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { OutputFile } from "esbuild";

const marker = ".go-mapper-build";
const workerAsset = /^worker-[A-Z0-9]{8}(?:\.exe)?$/;
const legacyWorker = /^worker-[a-f0-9]{64}(?:\.exe)?$/;

async function isLegacyBundle(directory: string, assets: string[]) {
  if (!assets.length || !assets.every((name) => legacyWorker.test(name))) {
    return false;
  }

  const app = await readFile(join(directory, "app.mjs"), "utf8");
  if (!assets.some((name) => app.includes(JSON.stringify("./" + name)))) {
    return false;
  }

  for (const name of assets) {
    const digest = createHash("sha256")
      .update(await readFile(join(directory, name)))
      .digest("hex");
    if (name !== "worker-" + digest && name !== "worker-" + digest + ".exe") {
      return false;
    }
  }

  return true;
}

async function hasPreviousBundle(directory: string) {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  if (!info) {
    return false;
  }

  const occupied = () =>
    new Error(`Bundle output contains files Go Content Mapper does not manage: ${directory}`);
  if (!info.isDirectory()) {
    throw occupied();
  }

  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length === 0) {
    return true;
  }

  const names = entries.map((entry) => entry.name);
  if (!names.includes("app.mjs") || entries.some((entry) => !entry.isFile())) {
    throw occupied();
  }

  const assets = names.filter((name) => name !== "app.mjs" && name !== marker);
  if (names.includes(marker)) {
    if (
      assets.every((name) => workerAsset.test(name)) &&
      (await readFile(join(directory, marker), "utf8")) === "go-content-mapper\n"
    ) {
      return true;
    }
  } else if (await isLegacyBundle(directory, assets)) {
    return true;
  }

  throw occupied();
}

const host = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function reclaim(lock: string, owner: string) {
  const busy = new Error("Another Go bundle is publishing or requires manual recovery at " + lock);
  if (!(await lstat(lock)).isDirectory()) {
    throw busy;
  }

  const entries = await readdir(lock, { withFileTypes: true });
  const owners = entries.filter((entry) => entry.name !== "previous");
  if (owners.length !== 1 || !owners[0].isFile()) {
    throw busy;
  }

  const [token] = owners;
  const match = token.name.match(/^([a-f0-9]{16})-([1-9]\d{0,9})-([a-f0-9-]{36})$/);
  if (!match || match[1] !== host || !exited(Number(match[2]))) {
    throw busy;
  }

  // Only one recovering process can rename this particular owner's token.
  await rename(join(lock, token.name), owner);
  return { owner, interrupted: true };
}

async function acquire(lock: string) {
  const owner = join(lock, `${host}-${process.pid}-${randomUUID()}`);

  try {
    await mkdir(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    return reclaim(lock, owner);
  }

  try {
    await writeFile(owner, "", { flag: "wx" });
  } catch (error) {
    await cleanup(lock, () => rmdir(lock));
    throw error;
  }

  return { owner, interrupted: false };
}

async function recover(previous: string, destination: string, scratch: string) {
  try {
    if (!(await hasPreviousBundle(previous))) {
      return;
    }
    if (!(await hasPreviousBundle(destination))) {
      await rename(previous, destination);
      return;
    }

    // Only a completed installation can supersede the backup. An empty
    // directory is a valid build target but isn't evidence of an install.
    if (!(await readdir(destination)).includes("app.mjs")) {
      throw new Error("Output directory is empty, manual recovery required");
    }

    await rename(previous, join(scratch, "superseded"));
  } catch (error) {
    throw new Error(`Cannot recover previous bundle at ${previous}: ${String(error)}`, { cause: error });
  }
}

async function install(next: string, destination: string, previous: string) {
  const replacing = await hasPreviousBundle(destination);
  if (replacing) {
    await rename(destination, previous);
  }

  try {
    await rename(next, destination); // Commit point.
  } catch (error) {
    if (replacing) {
      try {
        await rename(previous, destination);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], "Previous bundle retained at " + previous);
      }
    }

    throw error;
  }

  return replacing;
}

async function cleanup(path: string, remove: () => Promise<void>) {
  try {
    await remove();
  } catch (error) {
    process.emitWarning(`Bundle cleanup failed at ${path}: ${String(error)}`);
  }
}

export async function publishBundle(outDir: string, files: readonly OutputFile[]) {
  if (outDir === dirname(outDir)) {
    throw new Error("Bundle output cannot be a filesystem root");
  }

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
  const previous = join(lock, "previous");

  try {
    await mkdir(next);
    for (const { name, bytes } of outputs) {
      await writeFile(join(next, name), bytes, { mode: name === "app.mjs" ? 0o644 : 0o755 });
    }

    await writeFile(join(next, marker), "go-content-mapper\n");

    const { owner, interrupted } = await acquire(lock);

    try {
      if (interrupted) {
        await recover(previous, destination, scratch);
      }

      const replaced = await install(next, destination, previous);
      if (replaced) {
        await cleanup(previous, () => rename(previous, join(scratch, "retired")));
      }
    } finally {
      await cleanup(lock, async () => {
        // Failed rollback or backup cleanup leaves the owner token for recovery.
        if ((await readdir(lock)).includes("previous")) {
          return;
        }

        await rm(owner);
        await rmdir(lock);
      });
    }
  } finally {
    await cleanup(scratch, () => rm(scratch, { recursive: true, force: true }));
  }
}
