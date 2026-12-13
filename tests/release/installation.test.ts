import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { node, root } from "../support/process.ts";
import { analyzerFile, archiveURL, host, source } from "./packages.ts";

// The macOS sandbox cannot write to the runner's home directory.
if (process.platform === "darwin" && process.env.TEST_TMPDIR) {
  vi.stubEnv("HOME", process.env.TEST_TMPDIR);
  afterAll(() => {
    vi.unstubAllEnvs();
  });
}

function install(directory: string, optional: boolean) {
  const manifest = {
    private: true,
    type: "module",
    dependencies: { [source.name]: archiveURL("mapper") },
    optionalDependencies: optional ? { [host]: archiveURL("platform") } : {},
  };
  writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
  writeFileSync(join(directory, "go.mod"), "module example.org/verify\n\ngo 1.26.0\n");
  for (const fixture of ["arithmetic", "release"]) {
    cpSync(join(root, "tests/fixtures", fixture), join(directory, fixture), {
      recursive: true,
      dereference: true,
    });
  }
  const flags = [
    "install",
    optional ? "--include=optional" : "--omit=optional",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
  ];
  const cli = process.env.npm_execpath;
  if (process.platform === "win32") {
    if (!cli) {
      throw new Error("Set npm_execpath to npm-cli.js on Windows");
    }
    execFileSync(node, [cli, ...flags], { cwd: directory });
  } else {
    execFileSync("npm", flags, { cwd: directory });
  }
}

function consumer() {
  // Exercise cgo include and library paths containing spaces.
  const directory = mkdtempSync(join(tmpdir(), "go mapper pack "));
  const installed = createRequire(join(directory, "package.json"));
  const analyzer = () => installed("./node_modules/go-content-mapper/dist/compiler/workspace.js").analyzer();
  const cleanup = () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  return { directory, analyzer, cleanup };
}

describe("with the native dependency", () => {
  const { directory, analyzer, cleanup } = consumer();
  beforeAll(() => install(directory, true), 120_000);
  afterAll(cleanup);

  // Reproduce macOS /var -> /private/var on Linux as well.
  const temp = process.platform === "linux" ? join(directory, "linked-temp") : tmpdir();
  beforeAll(() => {
    if (process.platform === "linux") {
      symlinkSync(tmpdir(), temp, "dir");
    }
  });

  test("runs the packaged editor analyzer without Go on PATH", () => {
    const path = analyzer();
    const expected = join(directory, "node_modules", host, "bin", analyzerFile);
    expect(realpathSync(path)).toBe(realpathSync(expected));
    execFileSync(path, ["--editor"], {
      cwd: directory,
      env: { ...process.env, PATH: "" },
      input: "",
      timeout: 10_000,
    });
  });

  test.each([
    { mode: "default build", flag: "" },
    { mode: "consumer build tag", flag: "-tags=gomapperbench" },
  ])("calls Go without enabling internal traces ($mode)", ({ flag }) => {
    const result = execFileSync(node, ["--import", "go-content-mapper/register", "release/main.ts"], {
      cwd: directory,
      env: {
        ...process.env,
        GOWORK: "off",
        TMPDIR: temp,
        GOFLAGS: [process.env.GOFLAGS, flag].filter(Boolean).join(" "),
        GO_MAPPER_BENCH_TRACE: directory,
      },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(result.trim()).toBe("42");
    expect(existsSync(join(directory, "go.txt"))).toBe(false);
  });
});

test("without optional packages the bundled Go sources can build an analyzer", () => {
  const { directory, analyzer, cleanup } = consumer();
  try {
    install(directory, false);
    expect(existsSync(join(directory, "node_modules", host))).toBe(false);
    const result = execFileSync(analyzer(), [], {
      cwd: directory,
      input: JSON.stringify({ file: join(directory, "arithmetic/math.go") }),
      env: { ...process.env, GOWORK: "off" },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(JSON.parse(result).names).toContain("Add");
  } finally {
    cleanup();
  }
});
