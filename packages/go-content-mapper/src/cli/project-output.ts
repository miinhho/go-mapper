import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}
const marker = "manifest.json";
type Manifest = { format: string; bindings: Record<string, string>; hashes: Record<string, string> };

export async function previousBuild(directory: string): Promise<Manifest | undefined> {
  const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return;
  const occupied = new Error("Refusing to replace unmanaged Go output in " + directory);
  if (!info.isDirectory()) throw occupied;
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some((entry) => !entry.isFile()) || !entries.some((entry) => entry.name === marker))
    throw occupied;
  const result: Manifest = JSON.parse(await readFile(join(directory, marker), "utf8"));
  if (result?.format !== "go-content-mapper/1" || !result.bindings || !result.hashes) throw occupied;
  for (const { name } of entries) {
    if (name === marker) continue;
    if (
      !/^(?:[a-f0-9]{64}\.mjs|worker-[a-f0-9]{64}(?:\.exe)?)$/.test(name) ||
      result.hashes[name] !== digest(await readFile(join(directory, name)))
    )
      throw occupied;
  }
  return result;
}

export async function readOutput(out: string, file: string) {
  const path = relative(await realpath(out), await realpath(file));
  if (isAbsolute(path) || path.startsWith(".." + sep) || !(await lstat(file)).isFile())
    throw new Error("Unexpected output path " + file);
  return readFile(file, "utf8");
}

export interface Change {
  path: string;
  original: string;
  content: string;
}

export async function publishProject(
  out: string,
  assets: Map<string, Buffer>,
  bindings: Map<string, string>,
  changes: Change[],
) {
  const directory = join(out, ".go");
  const lock = join(out, ".go-mapper-lock");
  await mkdir(lock);
  let recover = false;
  try {
    const previous = await previousBuild(directory);
    const next = await mkdtemp(join(lock, "next-"));
    const hashes: Record<string, string> = {};
    for (const [name, data] of assets) {
      hashes[name] = digest(data);
      await writeFile(join(next, name), data, { mode: name.startsWith("worker-") ? 0o755 : 0o644 });
    }
    await writeFile(
      join(next, marker),
      JSON.stringify({ format: "go-content-mapper/1", bindings: Object.fromEntries(bindings), hashes }),
    );
    for (const [i, change] of changes.entries()) {
      if ((await readOutput(out, change.path)) !== change.original)
        throw new Error("Output changed during build: " + change.path);
      await writeFile(join(lock, "new-" + i), change.content, {
        mode: (await lstat(change.path)).mode & 0o777,
      });
    }
    const moves: [string, string][] = [];
    async function move(from: string, to: string) {
      await rename(from, to);
      moves.push([from, to]);
    }
    try {
      if (previous) await move(directory, join(lock, "previous"));
      if (assets.size) await move(next, directory);
      for (const [i, change] of changes.entries()) {
        await move(change.path, join(lock, "old-" + i));
        await move(join(lock, "new-" + i), change.path);
      }
    } catch (error) {
      try {
        for (const [from, to] of moves.reverse()) await rename(to, from);
      } catch (rollback) {
        recover = true;
        throw new AggregateError([error, rollback], "Previous files retained at " + lock);
      }
      throw error;
    }
  } finally {
    if (!recover) await rm(lock, { recursive: true, force: true, maxRetries: 3 });
  }
}
