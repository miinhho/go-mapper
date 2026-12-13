import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, onTestFinished } from "vitest";
import { collect } from "../../bench/ipc/trace.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "mapper-test-clock-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name: string, data: string) => writeFileSync(join(dir, name), data);
  put("node.txt", "0 1 4 10 11\n100 101 106 110 111");
  const sites = ["enqueue", "submit", "publish", "accept", "reply", "receive", "notify", "deliver"];
  sites.forEach((site, i) => put(site, [i + 2, i + 102].join("\n")));
  return { dir, put };
}

test("serial trace partitions the call and excludes warmup and final flush", () => {
  const { dir, put } = fixture();
  put("go.txt", "0 0 0 0 0\n1 2 3 4 5\n0 0 0 0 0");
  const samples = collect(dir, 2, 1, true, true);
  expect(samples.total).toEqual([11]);
  expect(samples.sendSync).toEqual([5]);
  expect(samples["go.pickup"]).toEqual([4]);
  const path = Object.entries(samples).filter(
    ([key]) => !key.startsWith("go.") && !["sendSync", "total"].includes(key),
  );
  expect(path.map(([, n]) => n)).toEqual(Array(11).fill([1]));
  expect(collect(dir, 2, 1, false, false)).toEqual({ total: [11], sendSync: [5] });
});

test("rejects missing or misordered samples rather than aligning different calls", () => {
  const { dir, put } = fixture();
  put("node.txt", "0 1 4 10 11\n100 101 999 110 111");
  expect(() => collect(dir, 2, 1, false, false)).toThrow(/Invalid Node/);
  put("node.txt", "0 1 4 10 11\n100 101 106 110 111");
  put("accept", "4");
  expect(() => collect(dir, 2, 1, true, false)).toThrow(/accept/);
  put("accept", "4\n103");
  expect(() => collect(dir, 2, 1, true, false)).toThrow(/request/);
});

test("rejects blank trace fields before coercing timestamps", () => {
  const { dir, put } = fixture();
  put("accept", "\n104");
  expect(() => collect(dir, 2, 1, true, false)).toThrow(/accept/);
});
