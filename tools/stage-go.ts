import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Keep sources for worker builds and hosts without a matching analyzer.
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

const hosts = [
  ["linux", "linux"],
  ["darwin", "darwin"],
  ["win32", "windows"],
] as const;
const architectures = [
  ["x64", "amd64"],
  ["arm64", "arm64"],
] as const;
const all = process.argv.includes("--all");
for (const [platform, GOOS] of hosts) {
  for (const [arch, GOARCH] of architectures) {
    if (!all && (platform !== process.platform || arch !== process.arch)) {
      continue;
    }
    const name = platform === "win32" ? "analyzer.exe" : "analyzer";
    const binary = join(output, platform + "-" + arch, name);
    execFileSync(
      "go",
      ["build", "-mod=readonly", "-trimpath", "-ldflags=-s -w", "-o", binary, "./cmd/analyze"],
      {
        cwd: output,
        env: { ...process.env, GOOS, GOARCH, CGO_ENABLED: "0", GOWORK: "off" },
        stdio: "inherit",
      },
    );
  }
}
