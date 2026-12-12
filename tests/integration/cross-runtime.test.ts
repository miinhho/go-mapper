import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";

test("both loaders isolate concurrent calls with private Go types and nested presence", async () => {
  const { put, tsc, dev, build, run } = await consumer();
  await put(
    "src/inventory.go",
    `package inventory

type stock uint8
type item struct { Count *stock \`json:"count"\` }
type batch struct {
    ID uint32
    Sites map[string][]*item
}
type report struct {
    Batch batch
    Valid bool
}

// Check presence in Go so symmetric mistakes in both codecs cannot cancel out.
func Inspect(b batch) report {
    absent, ok := b.Sites["absent"]
    empty := b.Sites["empty"]
    items := b.Sites["north.rack"]
    valid := ok && absent == nil && empty != nil && len(empty) == 0 &&
        len(items) == 3 && items[0] == nil &&
        items[1] != nil && items[1].Count == nil &&
        items[2] != nil && items[2].Count != nil && uint32(*items[2].Count) == b.ID
    return report{Batch: b, Valid: valid}
}
`,
  );
  await put(
    "src/main.ts",
    `import { Inspect } from "./inventory.go";

function batch(id: number) {
  return { ID: id, Sites: {
    absent: null, empty: [], "north.rack": [null, { count: null }, { count: id }],
  }};
}

const inputs = [0, 255, 42, 1, 200, 13].map(batch);
const reports = await Promise.all(inputs.map((input) => Inspect(input)));
for (const [i, { Batch, Valid }] of reports.entries()) {
  const sites = Batch.Sites;
  if (!Valid || Batch.ID !== inputs[i].ID || sites?.absent !== null || sites.empty?.length !== 0)
    throw Error("lost batch identity or collection presence");
  const items = sites["north.rack"];
  if (items?.[0] !== null || items[1]?.count !== null || items[2]?.count !== inputs[i].ID)
    throw Error("lost pointer presence");
}

const unchecked = Inspect as (input: unknown) => Promise<unknown>;
for (const count of [256, "1", undefined]) {
  const invalid = { ID: 1, Sites: { "north.rack": [null, { count }] } };
  try {
    await unchecked(invalid);
  } catch (error) {
    if (!(error instanceof TypeError) || !error.message.includes('argument 1.Sites["north.rack"][1].count'))
      throw error;
    continue;
  }
  throw Error("invalid stock accepted");
}
if (!(await Inspect(batch(0))).Valid) throw Error("failed to reuse binding");
console.log("ok");
`,
  );
  tsc();
  expect(dev()).toBe("ok");
  build();
  expect(run(["--import", "go-content-mapper/prebuilt", "dist/main.js"])).toBe("ok");
});
