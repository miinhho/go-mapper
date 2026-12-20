import { join } from "node:path";
import { expect, onTestFinished } from "vitest";
import { goProject } from "./go-project.js";
import { runNode } from "./process.js";

interface BuildEvent {
  code: string;
  error?: unknown;
  result?: { close(): Promise<void> } | null;
}

interface Watcher {
  on(name: "event", listener: (event: BuildEvent) => void): void;
  close(): Promise<void>;
}

export async function watchDependencyEdits(start: (root: string) => Watcher | Promise<Watcher>) {
  const { directory, put, importPath } = await goProject();
  await put("dep/value.go", "");
  await put("a/api.go", `package a\nimport "${importPath}/dep"\nconst Value = dep.Label\n`);
  await put("entry.js", 'import { Value } from "./a/api.go"; console.log(Value);');

  const watcher = await start(directory);
  onTestFinished(() => watcher.close());
  let pending = Promise.withResolvers<BuildEvent>();
  watcher.on("event", (event) => {
    if (event.code === "ERROR" || event.code === "BUNDLE_END") {
      pending.resolve(event);
    }
  });
  async function nextBuild() {
    const event = await pending.promise;
    pending = Promise.withResolvers<BuildEvent>();
    await event.result?.close();
    return event.error;
  }

  expect(String(await nextBuild())).toContain(importPath + "/dep");
  async function save(label: string) {
    await put("dep/value.go", `package dep\nconst Label = "${label}"\n`);
    expect(await nextBuild()).toBeUndefined();
    const result = runNode([join(directory, "dist/entry.js")]);
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }
  const first = await save("fixed");
  await put("dep/value.go", "");
  expect(String(await nextBuild())).toContain(importPath + "/dep");
  return [first, await save("repaired"), await save("updated")];
}
