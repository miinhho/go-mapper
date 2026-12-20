import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { collect } from "../ipc/trace.ts";

function fixture(count = 2) {
  const dir = mkdtempSync(join(tmpdir(), "mapper-test-clock-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name: string, data: string) => writeFileSync(join(dir, name), data);
  const starts = Array.from({ length: count }, (_, index) => index * 100);
  put(
    "node.txt",
    starts.map((start) => [0, 1, 4, 10, 11].map((delta) => start + delta).join(" ")).join("\n"),
  );
  const sites = ["enqueue", "submit", "publish", "accept", "reply", "receive", "notify", "deliver"];
  sites.forEach((site, i) => put(site, starts.map((start) => start + i + 2).join("\n")));
  return { dir, put };
}

test("serial trace partitions the call and excludes warmup and final flush", () => {
  const { dir, put } = fixture();
  put("reply", "6\n107");
  put("receive", "7\n110");
  put("notify", "8\n111");
  put("deliver", "9\n112");
  put("node.txt", "0 1 4 10 11\n100 101 106 113 114");
  put("go.txt", "0 0 0 0 0\n1 2 3 4 5\n0 0 0 0 0");
  const samples = collect(dir, 2, 1, true, true);
  expect(samples.total).toEqual([14]);
  expect(samples.sendSync).toEqual([5]);
  expect(samples["go.pickup"]).toEqual([4]);
  expect(samples).toMatchObject({
    deadline: [1],
    enqueue: [1],
    dispatch: [1],
    loan: [1],
    request: [1],
    handler: [2],
    response: [3],
    copy: [1],
    delivery: [1],
    resolve: [1],
    cleanup: [1],
  });
  expect(collect(dir, 2, 1, false, false)).toEqual({ total: [14], sendSync: [5] });
});

describe("trace validation", () => {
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
    const { dir, put } = fixture(3);
    put("enqueue", "2\n   \n202");
    expect(() => collect(dir, 3, 2, true, false)).toThrow(/Invalid trace data in enqueue/);
  });
});
