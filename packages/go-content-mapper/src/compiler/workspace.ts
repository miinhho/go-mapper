import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../../../", import.meta.url));
export const cache = resolve(root, ".go-mapper");
export const executable = process.platform === "win32" ? ".exe" : "";
export const analyzer = resolve(cache, `analyzer${executable}`);
