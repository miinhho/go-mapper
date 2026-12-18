import { lstat, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";

export const assetDirectory = ".go-mapper/turbopack";
export const markerRule = "*.gomarker";
export const markerQuery = /^\?go-mapper-binding=([a-f0-9]{64})$/;

export interface PublicMarker {
  path: string;
  key: string;
}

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

export async function removePublicMarkers(distDir: string, markers: PublicMarker[]) {
  await Promise.all(
    markers.map(async ({ path, key }) => {
      const file = join(distDir, path);
      if ((await readMarker(file)) === key) {
        await unlink(file);
      }
    }),
  );
}
