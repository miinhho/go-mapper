import { architectures, buildAnalyzer, platforms } from "./platforms.ts";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Keep sources for worker builds and hosts without a matching analyzer.
const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "packages/go-content-mapper/dist/go");
mkdirSync(output, { recursive: true });
cpSync(join(root, "LICENSE"), join(output, "../LICENSE"));
for (const name of ["go.mod", "go.sum", "internal", "cmd/analyze"]) {
  cpSync(join(root, name), join(output, name), {
    recursive: true,
    filter: (file) => !file.endsWith("_test.go"),
  });
}

if (platforms.some((p) => p === process.platform) && architectures.some((a) => a === process.arch)) {
  buildAnalyzer(output, join(output, process.platform + "-" + process.arch), process.platform, process.arch);
}
