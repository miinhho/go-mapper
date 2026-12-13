import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const platforms = ["linux", "darwin", "win32"] as const;
export const architectures = ["x64", "arm64"] as const;

export function buildAnalyzer(source: string, directory: string, platform: string, arch: string) {
  const file = platform === "win32" ? "analyzer.exe" : "analyzer";
  const binary = join(directory, file);
  mkdirSync(directory, { recursive: true });

  execFileSync(
    "go",
    ["build", "-mod=readonly", "-trimpath", "-ldflags=-s -w", "-o", binary, "./cmd/analyze"],
    {
      cwd: source,
      env: {
        ...process.env,
        GOOS: platform === "win32" ? "windows" : platform,
        GOARCH: arch === "x64" ? "amd64" : arch,
        CGO_ENABLED: "0",
        GOWORK: "off",
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  chmodSync(binary, 0o755);
  return file;
}
