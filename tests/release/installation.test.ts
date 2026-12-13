import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { node, root } from "../support/process.ts";

test("a fresh project can import and call Go using the two release archives", async () => {
  const npm = process.env.npm_execpath;
  if (!npm) {
    throw new Error("Set npm_execpath to npm-cli.js for the installation test");
  }

  const cwd = await mkdtemp(join(tmpdir(), "go mapper pack "));
  onTestFinished(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));

  await writeFile(join(cwd, "package.json"), JSON.stringify({ private: true, type: "module" }));
  await writeFile(join(cwd, "go.mod"), "module example.org/verify\n\ngo 1.26.0\n");
  for (const fixture of ["arithmetic", "release"]) {
    await cp(join(root, "tests/fixtures", fixture), join(cwd, fixture), {
      recursive: true,
      dereference: true,
    });
  }

  // Keep npm and Go caches inside the writable macOS test sandbox.
  const env: NodeJS.ProcessEnv = { ...process.env, GOWORK: "off" };
  if (process.platform === "darwin") {
    env.HOME = process.env.TEST_TMPDIR ?? cwd;
  }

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

  const output = execFileSync(node, ["--import", "go-content-mapper/register", "release/main.ts"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 120_000,
  });
  expect(output.trim()).toBe("42");
});
