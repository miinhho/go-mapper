import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  assetDirectory,
  publishWorkers,
} from "../../../../packages/go-content-mapper/src/adapters/next/assets.js";
import {
  cleanMarkers,
  finishBuild,
} from "../../../../packages/go-content-mapper/src/adapters/next/output.js";
import type { BuildOutput } from "../../../../packages/go-content-mapper/src/adapters/next/session.js";
import { workerFile } from "../../../../packages/go-content-mapper/src/worker-build/filename.js";

const manifest = "bindings-61b65a29-b46d-4eea-8069-df51e50cc5d2.json";
const worker = workerFile(Buffer.from("worker"));

function assets(label: string) {
  const contents = Buffer.from(label);
  const file = workerFile(contents);
  const bindings = JSON.stringify({ key: { file, offset: 0 } });
  return new Map([
    [manifest, { contents: Buffer.from(bindings), executable: false }],
    [file, { contents, executable: true }],
    ["mapper.node", { contents: Buffer.from("addon"), executable: false }],
  ]);
}

async function fixture(standalone: boolean) {
  const projectDir = await mkdtemp(join(tmpdir(), "next-output-"));
  onTestFinished(() => rm(projectDir, { recursive: true, force: true, maxRetries: 4 }));
  const distDir = join(projectDir, ".next");
  const server = join(distDir, "standalone");
  const output: BuildOutput = { projectDir, distDir, manifest };
  if (standalone) {
    output.standaloneRoot = projectDir;
    await mkdir(server, { recursive: true });
    await writeFile(join(server, "server.js"), "");
  }
  await publishWorkers(projectDir, assets("worker"));
  return { output, server, source: join(projectDir, assetDirectory) };
}

describe("post-build validation", () => {
  test.each([false, true])(
    "rejects missing and altered files after hooks (standalone %s)",
    async (standalone) => {
      const { source, output } = await fixture(standalone);
      for (const name of [worker, "mapper.node", manifest]) {
        const file = join(source, name);
        const original = await readFile(file);
        await writeFile(file, "");
        await expect(finishBuild(output)).rejects.toThrow("unexpected contents of " + name);
        await rm(file);
        await expect(finishBuild(output)).rejects.toThrow("missing " + name);
        await writeFile(file, original, { mode: 0o755 });
      }
    },
  );

  test.skipIf(process.platform === "win32")("next start needs an executable worker after hooks", async () => {
    const { source, output } = await fixture(false);
    await chmod(join(source, worker), 0o644);
    await expect(finishBuild(output)).rejects.toMatchObject({ code: "EACCES" });
  });
});

describe("output cleanup", () => {
  test("standalone replaces a restored worker and removes the last owned output", async () => {
    const { server, output } = await fixture(true);
    const destination = join(server, assetDirectory);
    await publishWorkers(server, assets("old"));
    await finishBuild(output);
    expect((await readdir(destination)).sort()).toEqual(
      [".go-mapper-build", manifest, "mapper.node", worker].sort(),
    );
    await finishBuild({ ...output, manifest: null });
    await expect(readdir(destination)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("cleanup removes only the current build's markers from both public directories", async () => {
    const { server, output } = await fixture(true);
    const prefix = "a".repeat(32);
    const paths = [join(output.distDir, "static"), join(server, ".next/static")];
    for (const path of paths) {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "current.gomarker"), prefix + "0".repeat(32));
      await writeFile(join(path, "other.gomarker"), "b".repeat(64));
      await writeFile(join(path, "user.gomarker"), prefix + "z".repeat(32));
    }
    await cleanMarkers(output, prefix);
    for (const path of paths) {
      expect((await readdir(path)).sort()).toEqual(["other.gomarker", "user.gomarker"]);
    }
  });
});
