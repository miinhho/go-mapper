import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "vite";
import { goModulePlugin } from "go-content-mapper/vite";
import { waitUntil } from "../lifecycle/wait.ts";

function create() {
  return createServer({
    configFile: false,
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    plugins: [goModulePlugin()],
  });
}

function exited(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code === "ESRCH") {
      return true;
    }
    throw error;
  }
}

const server = await create();
const load = () => server.ssrLoadModule("/server.ts");
let pid;
try {
  await assert.rejects(server.transformRequest("/a/api.go"), /Vite Node SSR/);
  let current = await load();
  assert.equal(current.Label, "old!");
  assert.equal(await current.Value(), "a1");
  pid = await current.PID();

  async function edit(path, from, to) {
    const before = current;
    await writeFile(path, (await readFile(path, "utf8")).replace(from, to));
    await waitUntil(async () => {
      current = await load();
      return current !== before;
    }, "SSR reload after editing " + path);
  }

  for (const [path, from, to, value] of [
    ["a/helper.go", "1", "2", "a2"],
    ["a/api.go", '"a"', '"b"', "b2"],
  ]) {
    await edit(path, from, to);
    assert.equal(await current.Value(), value);
    await waitUntil(() => exited(pid), "previous worker exit");
    pid = await current.PID();
  }

  await edit("c/helper.go", "old", "new");
  assert.equal(current.Label, "new!");
  assert.equal(await current.PID(), pid);

  // A failed analysis has no new revision to notify Vite about the fix.
  await writeFile("c/helper.go", "package c\nconst prefix =\n");
  await waitUntil(async () => {
    try {
      await load();
      return false;
    } catch (error) {
      assert.match(error.message, /helper\.go/);
      return true;
    }
  }, "broken sibling rejected");
  await writeFile("c/helper.go", 'package c\nconst prefix = "fixed"\n');
  await waitUntil(async () => {
    try {
      return (await load()).Label === "fixed!";
    } catch {
      return false;
    }
  }, "recovery after fixing only the sibling");

  const other = await create();
  let second;
  try {
    await writeFile("c/helper.go", "package c\nconst prefix =\n");
    const firstLoad = () => other.ssrLoadModule("/server.ts");
    await assert.rejects(firstLoad(), /helper\.go/);
    await writeFile("c/helper.go", 'package c\nconst prefix = "initial"\n');
    await waitUntil(async () => {
      try {
        return (await firstLoad()).Label === "initial!";
      } catch {
        return false;
      }
    }, "recovery after an initial analysis failure");
    second = await (await firstLoad()).PID();
    assert.notEqual(second, pid);
  } finally {
    await other.close();
  }
  assert(exited(second));
  assert.equal(await current.PID(), pid);
} finally {
  await server.close();
}
assert(exited(pid));
