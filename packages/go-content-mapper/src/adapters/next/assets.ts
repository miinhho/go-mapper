import { glob, lstat, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";

export const assetDirectory = ".go-mapper/turbopack";
export const markerRule = "*.gomarker";
export const markerQuery = /^\?go-mapper-binding=([a-f0-9]{64})$/;

export async function readMarker(path: string) {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
  });
  if (entry?.isFile() && entry.size === 64) {
    return readFile(path, "utf8");
  }
}

// Scan on exit too: a failed compile can leave markers before the Next hook ever runs.
export async function removePublicMarkers(distDir: string, prefix: string) {
  for await (const name of glob("**/*.gomarker", { cwd: join(distDir, "static") })) {
    const file = join(distDir, "static", name);
    const key = await readMarker(file);
    if (key?.startsWith(prefix) && /^[a-f0-9]{64}$/.test(key)) {
      await unlink(file);
    }
  }
}
