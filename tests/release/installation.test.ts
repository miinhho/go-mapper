import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { node, npm, root } from "../support/process.ts";

const releaseTimeout = 300_000;

describe("release archives", { timeout: releaseTimeout, concurrent: false }, () => {
  let cwd: string;
  let env: NodeJS.ProcessEnv;

  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "go mapper pack "));

    const { devDependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        devDependencies: {
          typescript: devDependencies.typescript,
          "@types/node": devDependencies["@types/node"],
        },
      }),
    );
    await writeFile(
      join(cwd, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          target: "ESNext",
          strict: true,
          rootDir: ".",
          outDir: "dist",
          types: ["node"],
        },
        include: ["release/main.ts"],
        contentMappers: [{ package: "go-content-mapper", extensions: [".go"] }],
      }),
    );
    await writeFile(join(cwd, "go.mod"), "module example.org/verify\n\ngo 1.26.0\n");
    for (const fixture of ["arithmetic", "release"]) {
      await cp(join(root, "tests/fixtures", fixture), join(cwd, fixture), {
        recursive: true,
        dereference: true,
      });
    }

    // A caller-supplied library directory must not override the packaged IPC archive.
    await writeFile(join(cwd, "libgomapper_ipc.a"), "wrong archive");
    env = {
      ...process.env,
      GOWORK: "off",
      GOMODCACHE: join(cwd, "empty-modcache"),
      GOPROXY: "off",
      GONOPROXY: "none",
      CGO_LDFLAGS: JSON.stringify("-L" + cwd),
    };

    const release = join(root, "tools/release");
    run(
      npm,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(release, "mapper.tgz"),
      join(release, "platform.tgz"),
    );
  }, releaseTimeout);

  afterAll(async () => {
    if (cwd) {
      await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  function run(...args: string[]) {
    return execFileSync(node, args, { cwd, env, encoding: "utf8", timeout: 120_000 }).trim();
  }

  async function hideCompiler() {
    const bin = join(cwd, "node_modules", "@go-content-mapper", process.platform + "-" + process.arch, "bin");
    await rename(bin, bin + "-hidden");
    onTestFinished(() => rename(bin + "-hidden", bin));
  }

  test("register calls Go from TypeScript in a fresh installation", () => {
    expect(run("--import", "go-content-mapper/register", "release/main.ts")).toBe("42");
  });

  test("prebuilt workers run without the compiler", async () => {
    run("node_modules/typescript/bin/tsc", "--runExternalCode");
    run("node_modules/go-content-mapper/dist/cli/index.js", "build");
    await hideCompiler();
    expect(run("--import", "go-content-mapper/prebuilt", "dist/release/main.js")).toBe("42");
  });

  test("register reports a missing analyzer", async () => {
    await hideCompiler();
    expect(() => run("--import", "go-content-mapper/register", "release/main.ts")).toThrow(
      /Missing Go analyzer/,
    );
  });
});
