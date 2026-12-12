import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Ship portable sources. The host Go toolchain compiles the analyzer on demand.
const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "packages/go-content-mapper/dist/go");
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(join(root, "LICENSE"), join(output, "../LICENSE"));
for (const name of ["go.mod", "go.sum", "internal", "cmd/analyze"]) {
  cpSync(join(root, name), join(output, name), {
    recursive: true,
    filter: (file) => !file.endsWith("_test.go"),
  });
}
