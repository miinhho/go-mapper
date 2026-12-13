import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { digest } from "../prebuilt.js";

const host = digest(hostname()).slice(0, 16);

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function reclaim(lock: string, owner: string) {
  const busy = new Error(
    "Another Go publisher is active or manual recovery is required at " +
      lock +
      ". Stop all publishers before inspecting the owner and previous output.",
  );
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

export async function withPublicationLock(
  lock: string,
  publish: (previous: string, interrupted: boolean) => Promise<void>,
) {
  const { owner, interrupted } = await acquire(lock);

  try {
    await publish(join(lock, "previous"), interrupted);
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
}

export async function cleanup(path: string, remove: () => Promise<void>) {
  try {
    await remove();
  } catch (error) {
    process.emitWarning(`Go output cleanup failed at ${path}: ${String(error)}`);
  }
}
