import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { root } from "../support/process.ts";

export const release = join(root, "tools/release");
export const source = JSON.parse(readFileSync(join(root, "packages/go-content-mapper/package.json"), "utf8"));
export const host = `@${source.name}/${process.platform}-${process.arch}`;
export const analyzerFile = process.platform === "win32" ? "analyzer.exe" : "analyzer";

export function archiveURL(file: "mapper" | "platform") {
  return pathToFileURL(join(release, file + ".tgz")).href;
}
