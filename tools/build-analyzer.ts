import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = join(root, ".go-mapper");
const analyzer = join(cache, process.platform === "win32" ? "analyzer.exe" : "analyzer");

mkdirSync(cache, { recursive: true });
execFileSync("go", ["build", "-o", analyzer, "./cmd/analyze"], { cwd: root, stdio: "inherit" });
