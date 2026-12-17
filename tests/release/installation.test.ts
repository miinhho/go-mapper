import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { node, npm, root } from "../support/process.ts";

test("a fresh project can import and call Go using the two release archives", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "go mapper pack "));
  onTestFinished(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));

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
  const env = {
    ...process.env,
    GOWORK: "off",
    GOMODCACHE: join(cwd, "empty-modcache"),
    GOPROXY: "off",
    GONOPROXY: "none",
    CGO_LDFLAGS: JSON.stringify("-L" + cwd),
  };

  const release = join(root, "tools/release");
  execFileSync(
    node,
    [
      npm,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(release, "mapper.tgz"),
      join(release, "platform.tgz"),
    ],
    { cwd, env, timeout: 120_000 },
  );

  function run(...args: string[]) {
    return execFileSync(node, args, { cwd, env, encoding: "utf8", timeout: 120_000 }).trim();
  }

  run("node_modules/typescript/bin/tsc", "--runExternalCode");
  expect(run("--import", "go-content-mapper/register", "release/main.ts")).toBe("42");
  run("node_modules/go-content-mapper/dist/cli/index.js", "build");

  // A deployed worker must still run without the compiler.
  const bin = join(cwd, "node_modules", "@go-content-mapper", process.platform + "-" + process.arch, "bin");
  await rename(bin, bin + "-hidden");
  expect(run("--import", "go-content-mapper/prebuilt", "dist/release/main.js")).toBe("42");
  expect(() => run("--import", "go-content-mapper/register", "release/main.ts")).toThrow(
    /Missing Go analyzer/,
  );
});
