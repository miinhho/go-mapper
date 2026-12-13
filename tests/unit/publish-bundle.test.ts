import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { publishBundle } from "../../packages/go-content-mapper/dist/build/publish-bundle.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), rmdir: vi.fn(fs.rmdir) };
});

const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function simulateExitedOwner(lock: string) {
  const token = (await readdir(lock)).find((name) => name !== "previous")!;
  const child = spawnSync(process.execPath, ["-e", ""]);
  expect(child.status).toBe(0);
  await rename(join(lock, token), join(lock, token.replace(`-${process.pid}-`, `-${child.pid}-`)));
}

async function fixture() {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, "go-mapper-publish-"));
  onTestFinished(async () => {
    expect(dirname(await realpath(root))).toBe(parent);
    await rm(root, { recursive: true, force: true });
  });
  const out = join(root, "app");
  const lock = out + ".go-mapper-lock";
  const previous = join(lock, "previous");
  const publish = (text: string) =>
    publishBundle(out, [{ path: join(out, "app.mjs"), contents: Buffer.from(text), text, hash: "" }]);
  const app = (directory = out) => readFile(join(directory, "app.mjs"), "utf8");
  await publish("original");
  return { root, out, lock, previous, publish, app };
}

test("replaces a current-format bundle and removes temporary directories", async () => {
  const { root, publish, app } = await fixture();
  await publish("replacement");
  expect(await app()).toBe("replacement");
  expect(await readdir(root)).toEqual(["app"]);
});

test("restores the previous bundle when installation fails", async () => {
  const { root, publish, app } = await fixture();
  vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(new Error("install failed"));
  await expect(publish("replacement")).rejects.toThrow("install failed");
  expect(await app()).toBe("original");
  expect(await readdir(root)).toEqual(["app"]);
});

test("reports the retained bundle after failed rollback and recovers a dead publisher", async () => {
  const { out, lock, previous, publish, app } = await fixture();
  vi.mocked(rename)
    .mockImplementationOnce(fs.rename)
    .mockRejectedValueOnce(new Error("install failed"))
    .mockRejectedValueOnce(new Error("rollback failed"));
  await expect(publish("replacement")).rejects.toThrow("Previous bundle retained at " + previous);
  expect(await app(previous)).toBe("original");
  await expect(readdir(out)).rejects.toMatchObject({ code: "ENOENT" });

  await simulateExitedOwner(lock);
  vi.mocked(rename).mockClear();
  await publish("recovered");
  expect(rename).toHaveBeenCalledWith(previous, out);
  expect(await app()).toBe("recovered");
});

test("warns without rejecting a committed bundle when lock cleanup fails", async () => {
  const { app, publish, lock } = await fixture();
  const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  vi.mocked(rmdir).mockRejectedValueOnce(new Error("busy lock"));
  await publish("replacement");
  expect(await app()).toBe("replacement");
  expect(warning).toHaveBeenCalledWith(expect.stringContaining(lock));
});

test("preserves the installed bundle when backup cleanup fails", async () => {
  const { app, publish, previous, lock, out } = await fixture();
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
  await publish("final");
  expect(await app()).toBe("final");
});

test("refuses a concurrent publisher and never steals an unrecognized lock", async () => {
  const { lock, publish, app } = await fixture();
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    await expect(publish("concurrent")).rejects.toThrow("Another Go bundle");
    await fs.rename(from, to);
  });
  await publish("winner");
  expect(await app()).toBe("winner");
  await mkdir(lock);
  await expect(publish("unknown")).rejects.toThrow("manual recovery");
  expect(await app()).toBe("winner");
});

test("preserves modified app code and untracked worker-shaped files", async () => {
  const { out, publish, app } = await fixture();
  const extra = join(out, "worker-1234ABCD");
  await writeFile(extra, "user data");

  await expect(publish("replacement")).rejects.toThrow(/does not manage/);
  expect(await readFile(extra, "utf8")).toBe("user data");
  expect(await app()).toBe("original");

  await rm(extra);
  await writeFile(join(out, "app.mjs"), "local edit");
  await expect(publish("replacement")).rejects.toThrow(/does not manage/);
  expect(await app()).toBe("local edit");
});
