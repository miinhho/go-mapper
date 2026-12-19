import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { publishBundle } from "../../../packages/go-content-mapper/src/bundle/publish-bundle.js";
import { publishAssets } from "../../../packages/go-content-mapper/src/publication/assets.js";
import { publishProject } from "../../../packages/go-content-mapper/src/build/output.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: vi.fn<typeof fs.rename>(fs.rename),
    rmdir: vi.fn<typeof fs.rmdir>(fs.rmdir),
    rm: vi.fn<typeof fs.rm>(fs.rm),
  };
});

const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function simulateExitedOwner(lock: string) {
  const token = (await readdir(lock)).find((name) => name !== "previous");
  if (!token) {
    throw new Error("Missing publisher token in " + lock);
  }
  const child = spawnSync(process.execPath, ["-e", ""]);
  expect(child.status).toBe(0);
  await rename(join(lock, token), join(lock, token.replace(`-${process.pid}-`, `-${child.pid}-`)));
}

async function publication(kind: "standalone" | "bundle") {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "go-mapper-publish-"));
  const standalone = kind === "standalone";
  const main = join(root, "main.js");
  if (standalone) {
    await writeFile(main, "app code");
  }
  onTestFinished(async () => {
    expect(dirname(await realpath(root))).toBe(parent);
    try {
      const content = existsSync(main) ? await readFile(main, "utf8") : undefined;
      expect(content).toBe(standalone ? "app code" : undefined);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  const out = join(root, standalone ? ".go" : "app");
  const lock = standalone ? join(root, ".go-mapper-lock") : out + ".go-mapper-lock";
  const previous = join(lock, "previous");
  const entry = standalone ? "register.mjs" : "app.mjs";
  const publish = (text: string) =>
    standalone
      ? publishProject(root, new Map([[entry, { contents: Buffer.from(text), executable: false }]]))
      : publishBundle(out, [{ path: join(out, entry), contents: Buffer.from(text), text, hash: "" }]);
  const app = (directory = out) => readFile(join(directory, entry), "utf8");
  await publish("original");
  return { root, out, lock, previous, publish, app, entry };
}

test.skipIf(process.platform === "win32")(
  "asset permissions follow the publisher's intent regardless of filename",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "go-mapper-modes-"));
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
    const destination = join(root, "assets");
    await publishAssets(
      {
        destination,
        lock: join(root, "lock"),
        marker: "manifest",
        format: "test",
        occupied: () => "unexpected output",
        valid: () => false,
      },
      new Map([
        ["server", { contents: Buffer.from("executable"), executable: true }],
        ["worker-info", { contents: Buffer.from("data"), executable: false }],
      ]),
    );
    expect((await fs.stat(join(destination, "server"))).mode & 0o100).toBe(0o100);
    expect((await fs.stat(join(destination, "worker-info"))).mode & 0o111).toBe(0);
  },
);

describe.each(["standalone", "bundle"] as const)("%s publication", (kind) => {
  const fixture = () => publication(kind);
  const clean = kind === "standalone" ? [".go", "main.js"] : ["app"];
  test("replaces a current-format output and removes temporary directories", async () => {
    const { root, publish, app } = await fixture();
    await publish("replacement");
    expect(await app()).toBe("replacement");
    expect((await readdir(root)).sort()).toEqual(clean);
  });

  test("keeps the original output when backup fails", async () => {
    const { root, publish, app } = await fixture();
    vi.mocked(rename).mockRejectedValueOnce(new Error("backup failed"));
    await expect(publish("replacement")).rejects.toThrow("backup failed");
    expect(await app()).toBe("original");
    expect((await readdir(root)).sort()).toEqual(clean);
  });

  test("restores the previous output when installation fails", async () => {
    const { root, publish, app } = await fixture();
    vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(new Error("install failed"));
    await expect(publish("replacement")).rejects.toThrow("install failed");
    expect(await app()).toBe("original");
    expect((await readdir(root)).sort()).toEqual(clean);
  });

  test("reports retained output after failed rollback and recovers a dead publisher", async () => {
    const { out, lock, previous, publish, app } = await fixture();
    vi.mocked(rename)
      .mockImplementationOnce(fs.rename)
      .mockRejectedValueOnce(new Error("install failed"))
      .mockRejectedValueOnce(new Error("rollback failed"));
    await expect(publish("replacement")).rejects.toThrow("Previous Go output retained at " + previous);
    expect(await app(previous)).toBe("original");
    await expect(readdir(out)).rejects.toMatchObject({ code: "ENOENT" });

    await simulateExitedOwner(lock);
    vi.mocked(rename).mockClear();
    await publish("recovered");
    expect(rename).toHaveBeenCalledWith(previous, out);
    expect(await app()).toBe("recovered");
  });

  test("warns without rejecting committed output when lock cleanup fails", async () => {
    const { app, publish, lock } = await fixture();
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    vi.mocked(rmdir).mockRejectedValueOnce(new Error("busy lock"));
    await publish("replacement");
    expect(await app()).toBe("replacement");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(lock));
  });

  test("warns when recursive staging cleanup fails after commit", async () => {
    const { app, publish } = await fixture();
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    vi.mocked(rm).mockImplementationOnce(fs.rm).mockRejectedValueOnce(new Error("busy staging"));
    await publish("replacement");
    expect(await app()).toBe("replacement");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("busy staging"));
  });

  test("preserves installed output when backup cleanup fails", async () => {
    const { app, publish, previous, lock, out, entry } = await fixture();
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    vi.mocked(rename)
      .mockImplementationOnce(fs.rename)
      .mockImplementationOnce(fs.rename)
      .mockRejectedValueOnce(new Error("busy backup"));
    await publish("replacement");
    expect(await app()).toBe("replacement");
    expect(await app(previous)).toBe("original");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(previous));

    await simulateExitedOwner(lock);
    await rename(out, out + "-saved");
    await mkdir(out);
    await expect(publish("ambiguous")).rejects.toThrow("manual recovery");
    expect(await app(previous)).toBe("original");
    await simulateExitedOwner(lock);
    await rmdir(out);
    await rename(out + "-saved", out);
    await writeFile(join(previous, entry), "modified backup");
    await expect(publish("ambiguous")).rejects.toThrow(previous);
    expect(await app(previous)).toBe("modified backup");
    expect(await app()).toBe("replacement");

    await simulateExitedOwner(lock);
    await writeFile(join(previous, entry), "original");
    await publish("final");
    expect(await app()).toBe("final");
  });

  test("refuses a concurrent publisher and never steals an unrecognized lock", async () => {
    const { lock, publish, app } = await fixture();
    let attempted = false;
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      await expect(publish("concurrent")).rejects.toThrow("Another Go publisher");
      attempted = true;
      await fs.rename(from, to);
    });
    await publish("winner");
    expect(attempted).toBe(true);
    expect(await app()).toBe("winner");
    await mkdir(lock);
    await expect(publish("empty")).rejects.toThrow("manual recovery");
    expect(await readdir(lock)).toEqual([]);
    const marker = join(lock, "unknown");
    await writeFile(marker, "keep");
    await expect(publish("unknown")).rejects.toThrow("manual recovery");
    expect(await readFile(marker, "utf8")).toBe("keep");
    expect(await app()).toBe("winner");
  });

  test("preserves modified assets and untracked worker-shaped files", async () => {
    const { out, publish, app, entry } = await fixture();
    const extra = join(out, kind === "standalone" ? "worker-" + "a".repeat(64) : "worker-1234ABCD");
    await writeFile(extra, "user data");

    await expect(publish("replacement")).rejects.toThrow(/does not manage|unmanaged/);
    expect(await readFile(extra, "utf8")).toBe("user data");
    expect(await app()).toBe("original");

    await rm(extra);
    await writeFile(join(out, entry), "local edit");
    await expect(publish("replacement")).rejects.toThrow(/does not manage|unmanaged/);
    expect(await app()).toBe("local edit");
  });
});

test("removes only owned Go assets after the last Go import disappears", async () => {
  const { root, out } = await publication("standalone");
  await publishProject(root, new Map());
  expect(await readdir(root)).toEqual(["main.js"]);
  await mkdir(out);
  await writeFile(join(out, "mine"), "keep");
  await expect(publishProject(root, new Map())).rejects.toThrow("unmanaged");
  expect(await readFile(join(out, "mine"), "utf8")).toBe("keep");
});
