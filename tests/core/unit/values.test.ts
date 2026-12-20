import { runInNewContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";
import { createWorker } from "../../../packages/go-content-mapper/src/runtime/worker-session.js";
import type {
  Field,
  RuntimeRules,
  Signature,
  ValueType,
} from "../../../packages/go-content-mapper/src/types/signature.js";
import { compileSignature as bind } from "../../../packages/go-content-mapper/src/types/compile.js";

const rules: RuntimeRules = {
  scalars: {
    bool: { family: "boolean" },
    bytes: { family: "bytes" },
    string: { family: "string" },
    int: { family: "integer", bits: 64 },
    int64: { family: "integer", bits: 64 },
    int32: { family: "integer", bits: 32 },
    uint8: { family: "integer", bits: 8, unsigned: true },
    float32: { family: "float", bits: 32 },
  },
  maxDepth: 128,
  maxRecursiveRecords: 65536,
  maxRecursiveSlots: 262144,
  maxRecursiveBytes: 67108864,
  nullable: ["pointer", "slice", "bytes", "map"],
};
const compileSignature = (signature: Signature) => bind(signature, rules);

const signature: Signature = {
  name: "Update",
  params: [{ kind: "struct", fields: [{ name: "count", value: { kind: "int" } }] }],
  result: { kind: "slice", element: { kind: "int64" } },
};

const update = compileSignature(signature);

describe("input and result conversion", () => {
  test("validated arguments are independent from the objects passed by the caller", () => {
    const input = { count: 2n };
    const args = update.encode([input]);
    input.count = 3n;
    expect(args).toEqual({ arg0: { field0: 2n } });
    expect(() => update.encode([{}])).toThrow("argument 1.count is required");
    expect(() => update.encode([{ count: 1 }])).toThrow("argument 1.count must be int");
  });

  test("result decoding preserves nil, empty slices and full-width integers", () => {
    expect(update.decode(undefined)).toBeNull();
    expect(update.decode({ values: [] })).toEqual([]);
    expect(update.decode({ values: [(1n << 63n) - 1n] })).toEqual([(1n << 63n) - 1n]);
  });

  test("input initialization inspects nested fields once and snapshots buffers", () => {
    let reads = 0;
    const data = new Uint8Array([1, 255]);
    const send: Signature = {
      name: "Upload",
      params: [
        { kind: "slice", element: { kind: "struct", fields: [{ name: "body", value: { kind: "bytes" } }] } },
      ],
      result: { kind: "void" },
    };
    const upload = compileSignature(send);
    const input = upload.encode([
      [
        {
          get body() {
            reads++;
            return data;
          },
        },
      ],
    ]);
    data[0] = 0;
    expect(reads).toBe(1);
    expect(input).toEqual({ arg0: { values: [{ field0: new Uint8Array([1, 255]) }] } });
    expect(() => upload.encode([[{ body: [] }]])).toThrow("argument 1[0].body");
  });

  test("rejects ambiguous JS values before protobuf normalization", () => {
    const call: Signature = {
      name: "Send",
      params: [{ kind: "pointer", element: { kind: "int32" } }, { kind: "int64" }, { kind: "float32" }],
      result: { kind: "void" },
    };
    const send = compileSignature(call);
    expect(send.encode([null, 1n, 0])).toEqual({ arg0: undefined, arg1: 1n, arg2: 0 });
    expect(() => send.encode([undefined, 1n, 0])).toThrow("argument 1");
    expect(() => send.encode(["42", 1n, 0])).toThrow("argument 1");
    expect(() => send.encode([0, 42, 0])).toThrow("argument 2");
    expect(() => send.encode([0, 42n, 1e-100])).toThrow("argument 3");
  });
});

test("compiled codecs keep their original descriptors until a new revision is bound", () => {
  const scalar: { kind: "int32" | "bool" } = { kind: "int32" };
  const original: Signature = { name: "Echo", params: [scalar], result: scalar };
  const before = compileSignature(original);
  scalar.kind = "bool";
  const after = compileSignature(original);
  expect(before.encode([1])).toEqual({ arg0: 1 });
  expect(before.decode(1)).toBe(1);
  expect(() => before.encode([true])).toThrow("must be int32");
  expect(() => after.decode(1)).toThrow("must be bool");
  expect(after.encode([false])).toEqual({ arg0: false });
});

describe("map entries and keys", () => {
  test("nullable map elements preserve nil, zero and prototype keys", () => {
    const type = {
      kind: "map",
      key: { kind: "string" },
      element: { kind: "pointer", element: { kind: "int32" } },
    } as const;
    const codec = compileSignature({ name: "Map", params: [type], result: type });
    const value = { ["__proto__"]: 0, constructor: null, prototype: 1 };
    expect(codec.decode(codec.encode([value]).arg0)).toStrictEqual(value);
    expect(codec.decode({ values: [{ field1: "absent" }] })).toEqual({ absent: null });
    expect(() => codec.encode([{ entry: undefined }])).toThrow('argument 1["entry"] must be int32');
    const dictionary = Object.assign(Object.create(null), value);
    expect(codec.decode(codec.encode([dictionary]).arg0)).toStrictEqual(value);
    expect(() => codec.decode({ values: [{ field1: 7 }] })).toThrow(
      "Go worker result has an invalid string key",
    );
    expect(() => codec.encode([new Map()])).toThrow("string-keyed record");
  });

  test("ordinary maps skip keys deleted by an earlier getter during enumeration", () => {
    const type = { kind: "map", key: { kind: "string" }, element: { kind: "int32" } } as const;
    const codec = compileSignature({ name: "Echo", params: [type], result: type });
    const input: Record<string, number> = {
      get first() {
        delete input.second;
        return 1;
      },
      second: 2,
    };
    expect(codec.decode(codec.encode([input]).arg0)).toStrictEqual({ first: 1 });
  });

  test("integer and boolean map keys preserve zero values and reject coercion", () => {
    const inner = { kind: "map", key: { kind: "bool" }, element: { kind: "int32" } } as const;
    const type = { kind: "map", key: { kind: "int64" }, element: inner } as const;
    const codec = compileSignature({ name: "Table", params: [type], result: type });
    const table = new Map([
      [
        -1n,
        new Map([
          [false, 0],
          [true, 1],
        ]),
      ],
      [0n, null],
    ]);
    expect(codec.decode(codec.encode([table]).arg0)).toStrictEqual(table);
    const foreign = runInNewContext("new Map([[-1n, new Map([[false, 0], [true, 1]])], [0n, null]])");
    expect(codec.decode(codec.encode([foreign]).arg0)).toStrictEqual(table);
    expect(() => codec.encode([Object.create(Map.prototype)])).toThrow("must be a Map");
    expect(() => codec.encode([{}])).toThrow("must be a Map");
    expect(() => codec.encode([new Map([[1n, new Map([["false", 0]])]])])).toThrow("argument 1[1n]");
    expect(() => codec.encode([new Map([[1n, new Map([[false, null]])]])])).toThrow("argument 1[1n][false]");
    expect(() => codec.decode({ values: [{ field1: 0n }, { field1: 0n }] })).toThrow("duplicate map key");
    expect(() => codec.decode({ values: [Object.create({ field1: 0n })] })).toThrow("int64");
    for (const key of [null, 1, "1", false, 1n << 63n, -(1n << 63n) - 1n]) {
      expect(() => codec.encode([new Map([[key, null]])])).toThrow("int64");
      expect(() => codec.decode({ values: [{ field1: key }] })).toThrow("int64");
    }
  });

  test("nested integer maps enforce the same depth budget in both directions", () => {
    const type: ValueType = {
      kind: "struct",
      ref: 1,
      fields: [
        { name: "rows", value: { kind: "map", key: { kind: "int32" }, element: { kind: "ref", ref: 1 } } },
      ],
    };
    const codec = bind({ name: "Echo", params: [type], result: type }, { ...rules, maxDepth: 3 });
    const valid = { rows: new Map([[0, { rows: null }]]) };
    expect(codec.decode(codec.encode([valid]).arg0)).toStrictEqual(valid);
    const deep = { rows: new Map([[0, { rows: new Map() }]]) };
    expect(() => codec.encode([deep])).toThrow("argument 1.rows[0].rows exceeds 3 levels");
    const wire = compileSignature({ name: "Echo", params: [type], result: type }).encode([deep]);
    expect(() => codec.decode(wire.arg0)).toThrow("Go worker result.rows[0].rows exceeds 3 levels");
  });

  test("invalid integer keys fail before starting a worker", async () => {
    const table = { kind: "map", key: { kind: "uint8" }, element: { kind: "int32" } } as const;
    const start = vi.fn<() => never>(() => {
      throw new Error("unexpected worker startup");
    });
    const worker = createWorker(start, {
      schema: "",
      rules,
      signatures: [{ name: "Send", params: [table], result: { kind: "void" } }],
    });
    for (const key of [-1, 256, 1.5, NaN, Infinity, 1n, "1"]) {
      await expect(worker.call("Send", [new Map([[key, 1]])])).rejects.toThrow("uint8");
    }
    expect(start).not.toHaveBeenCalled();
  });
});

describe("input validation and error paths", () => {
  test("nullable array wrappers preserve field presence and reject sparse input", () => {
    const type = {
      kind: "array",
      length: 2,
      element: { kind: "pointer", element: { kind: "bool" } },
    } as const;
    const codec = compileSignature({ name: "Pair", params: [type], result: type });
    const inherited = Object.create({ field0: false });
    expect(codec.decode({ values: [inherited, { field0: false }] })).toEqual([null, false]);
    expect(() => codec.decode({ values: [{}] })).toThrow("Go worker result must have length 2");
    expect(() => codec.encode([[null]])).toThrow("argument 1 must have length 2");
    const pair: boolean[] = [];
    pair[1] = true;
    expect(() => codec.encode([pair])).toThrow("argument 1[0] is required");
  });

  test("variadic inputs distinguish omitted tails and validate each call", () => {
    const codec = compileSignature({
      name: "Log",
      params: [{ kind: "string" }, { kind: "slice", element: { kind: "float32" } }],
      variadic: true,
      result: { kind: "void" },
    });
    expect(() => codec.encode([])).toThrow("at least 1 argument");
    expect(codec.encode(["a"])).toStrictEqual({ arg0: "a", arg1: undefined });
    expect(codec.encode(["a", 0, -0])).toStrictEqual({ arg0: "a", arg1: { values: [0, -0] } });
    expect(() => codec.encode(["a", 1, 1e-100])).toThrow("argument 2[1] must be float32");
    expect(codec.decode(undefined)).toBeUndefined();
  });

  test("invalid calls do not reread bound descriptors or start the worker", async () => {
    let reads = 0;
    let starts = 0;
    const descriptor = {
      get kind(): "uint8" {
        reads++;
        return "uint8";
      },
    };
    const worker = createWorker(
      () => {
        starts++;
        throw new Error("unexpected worker startup");
      },
      { schema: "", rules, signatures: [{ name: "Send", params: [descriptor], result: { kind: "void" } }] },
    );
    const boundReads = reads;
    expect(boundReads).toBeGreaterThan(0);
    for (const input of [-1, 256, 1.5]) {
      await expect(worker.call("Send", [input])).rejects.toThrow("argument 1 must be uint8");
    }
    expect(reads).toBe(boundReads);
    expect(starts).toBe(0);
  });

  test("paths distinguish JSON tags, property names and quoted map keys", () => {
    const type = {
      kind: "struct",
      fields: [
        {
          name: "a.b",
          value: {
            kind: "map",
            key: { kind: "string" },
            element: { kind: "struct", fields: [{ name: "count", value: { kind: "uint8" } }] },
          },
        },
      ],
    } satisfies Signature["result"];
    const codec = compileSignature({ name: "Update", params: [type], result: type });
    const value = { "a.b": { ['k"y']: { count: 1 } } };
    const stringify = vi.spyOn(JSON, "stringify");
    try {
      codec.decode(codec.encode([value]).arg0);
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
    expect(() => codec.encode([{}])).toThrow('argument 1["a.b"] is required');
    value["a.b"]['k"y'].count = 256;
    expect(() => codec.encode([value])).toThrow(String.raw`argument 1["a.b"]["k\"y"].count must be uint8`);
    expect(() => codec.decode({ field0: { values: [{ field1: "ok", field0: {} }] } })).toThrow(
      'Go worker result["a.b"]["ok"].count must be uint8',
    );
  });
});

test("a revision binds the supplied numeric rule and presence policy", () => {
  const type = { kind: "uint8" } as const;
  const signature: Signature = { name: "Probe", params: [type], result: type };
  const original = bind(signature, rules);
  const revised = bind(signature, {
    scalars: { uint8: { family: "integer", bits: 16, unsigned: true } },
    maxDepth: 128,
    maxRecursiveRecords: 65536,
    maxRecursiveSlots: 262144,
    maxRecursiveBytes: 67108864,
    nullable: ["uint8"],
  });
  expect(() => original.encode([256])).toThrow("uint8");
  expect(revised.encode([256])).toEqual({ arg0: 256 });
  expect(revised.decode(undefined)).toBeNull();
  expect(() => original.decode(undefined)).toThrow("uint8");
  expect(() =>
    bind(signature, {
      scalars: {},
      maxDepth: 128,
      maxRecursiveRecords: 65536,
      maxRecursiveSlots: 262144,
      maxRecursiveBytes: 67108864,
      nullable: [],
    }),
  ).toThrow("Missing Go scalar rule");
});

test("sparse results cannot skip nested element validation", () => {
  const row = { kind: "slice", element: { kind: "int32" } } as const;
  const codec = compileSignature({
    name: "Rows",
    params: [],
    result: { kind: "struct", fields: [{ name: "items", value: row }] },
  });
  const values: number[] = [];
  values[1] = 42;

  expect(() => codec.decode({ field0: { values } })).toThrow("Go worker result.items[0] is required");
});

test("map keys must be well-formed strings in both directions", () => {
  const type = { kind: "map", key: { kind: "string" }, element: { kind: "string" } } as const;
  const codec = compileSignature({ name: "Names", params: [type], result: type });
  const key = "\ud800";

  expect(() => codec.encode([{ [key]: "name" }])).toThrow("argument 1 has an invalid string key");
  expect(() => codec.decode({ values: [{ field1: key, field0: "name" }] })).toThrow(
    "Go worker result has an invalid string key",
  );
});

describe("invalid type descriptors", () => {
  test("binding rejects missing and incompatible map key rules", () => {
    const map: ValueType = { kind: "map", key: { kind: "int32" }, element: { kind: "bool" } };
    const call: Signature = { name: "Lookup", params: [map], result: { kind: "void" } };
    for (const int32 of [undefined, { family: "float", bits: 32 }] as const) {
      const scalars = { ...rules.scalars, int32 };
      expect(() => bind(call, { ...rules, scalars })).toThrow("Unsupported Go map key int32");
    }
  });

  test("binding rejects unknown scalar families in serialized rules", () => {
    const scalars = JSON.parse('{"int32":{"family":"unknown"}}');
    const call: Signature = { name: "Count", params: [], result: { kind: "int32" } };
    expect(() => bind(call, { ...rules, scalars })).toThrow("Unknown Go scalar rule for int32");
  });

  test("unsupported numeric widths fail at signature binding", () => {
    const signature: Signature = { name: "Sum", params: [{ kind: "int32" }], result: { kind: "void" } };
    for (const family of ["integer", "float"] as const) {
      const scalars = { int32: { family, bits: 128 } };
      expect(() =>
        bind(signature, {
          scalars,
          maxDepth: 128,
          maxRecursiveRecords: 65536,
          maxRecursiveSlots: 262144,
          maxRecursiveBytes: 67108864,
          nullable: [],
        }),
      ).toThrow("128");
    }
  });
});

describe("record and string validation", () => {
  test("empty Go structs still require objects when the descriptor omits fields", () => {
    for (const type of [{ kind: "struct" }, { kind: "struct", ref: 1 }] as const) {
      const codec = compileSignature({ name: "Empty", params: [type], result: type });
      expect(codec.decode(codec.encode([{}]).arg0)).toStrictEqual({});
      expect(() => codec.encode([null])).toThrow("argument 1 must be an object");
      expect(() => codec.decode(undefined)).toThrow("Go worker result must be an object");
    }
  });

  test("invalid records and collection wrappers fail at their input path", () => {
    for (const input of [null, 1, []]) {
      expect(() => update.encode([input])).toThrow("argument 1 must be an object");
    }
    expect(() => update.decode({ values: "0" })).toThrow("Go worker result must be an array or null");
  });

  test("strings must be well-formed on both sides of the worker", () => {
    const text = { kind: "string" } as const;
    const codec = compileSignature({ name: "Echo", params: [text], result: text });
    for (const value of [42, "\ud800", "\udc00"]) {
      expect(() => codec.encode([value])).toThrow("argument 1 must be string");
      expect(() => codec.decode(value)).toThrow("Go worker result must be string");
    }
  });
});

const linkedNode: ValueType = {
  kind: "struct",
  ref: 1,
  fields: [{ name: "next", value: { kind: "pointer", element: { kind: "ref", ref: 1 } } }],
};

test("reverse operations preserve parameter positions and distinguish missing fields from false", () => {
  const flag = { kind: "bool" } as const;
  const codec = compileSignature({
    name: "Scan",
    params: [flag, { kind: "iterator", element: flag }, { kind: "callback", fields: [{ value: flag }] }],
    iterator: { kind: "pointer", element: flag },
    result: { kind: "void" },
  });
  const [input, callback, output] = codec.targets;
  expect(input).toMatchObject({ kind: "iterator", index: 1 });
  expect(callback).toMatchObject({ kind: "callback", index: 2, output: "Output2" });
  expect(output).toMatchObject({ kind: "yield", index: 3, output: "Output3" });
  if (callback.kind !== "callback" || output.kind !== "yield") {
    throw new Error("Expected callback and yield");
  }
  expect(callback.decode({ field0: false })).toEqual([false]);
  expect(() => callback.decode({})).toThrow(TypeError);
  expect(output.decode({})).toEqual([null]);
  expect(output.decode({ field0: false })).toEqual([false]);
});

describe("depth and expansion limits", () => {
  test("tuple and stream slots preserve the full depth budget for each value", () => {
    const fields: Field[] = [
      { name: "ok", value: { kind: "bool" } },
      { name: "head", value: linkedNode },
    ];
    const codec = bind(
      {
        name: "Walk",
        params: [{ kind: "callback", fields, element: { kind: "tuple", fields } }],
        result: { kind: "tuple", fields },
      },
      { ...rules, maxDepth: 2 },
    );
    const valid = { field0: true, field1: { field0: {} } };
    const deep = { field0: true, field1: { field0: { field0: {} } } };
    expect(codec.decode(valid)).toEqual([true, { next: { next: null } }]);
    const target = codec.targets[0];
    if (target.kind !== "callback") {
      throw new Error("Expected a callback");
    }
    const tuple = [true, { next: { next: null } }];
    expect(target.decode(valid)).toEqual(tuple);
    expect(target.encode?.(tuple)).toEqual(valid);
    expect(() => target.encode?.([true])).toThrow("callback result must have length 2");
    expect(() => target.encode?.([0, null])).toThrow("callback result[0]");
    expect(() => codec.decode(deep)).toThrow("Go worker result[1].next.next exceeds 2 levels");
    expect(() => target.decode(deep)).toThrow("Go stream item[1].next.next exceeds 2 levels");
  });

  test("recursive fields share a codec while each value has its own depth budget", () => {
    const codec = bind({ name: "Echo", params: [linkedNode], result: linkedNode }, { ...rules, maxDepth: 3 });
    const value = { next: { next: { next: null } } };
    const cyclic: { next: unknown } = { next: null };
    cyclic.next = cyclic;
    expect(() => codec.encode([cyclic])).toThrow("argument 1.next.next.next exceeds 3 levels");
    expect(() => codec.encode([{ next: value }])).toThrow("exceeds 3 levels");
    expect(() => codec.decode({ field0: { field0: { field0: {} } } })).toThrow("exceeds 3 levels");
    expect(codec.decode(codec.encode([value]).arg0)).toStrictEqual(value);
    expect(() => compileSignature({ name: "Bad", params: [], result: { kind: "ref", ref: 1 } })).toThrow(
      "Unknown Go struct reference",
    );
  });

  test("recursive records count each copy while ordinary slices stay unrestricted", () => {
    const node: ValueType = {
      kind: "struct",
      ref: 1,
      fields: [{ name: "children", value: { kind: "slice", element: { kind: "ref", ref: 1 } } }],
    };
    const limits = { ...rules, maxRecursiveRecords: 3 };
    const tree = bind({ name: "Tree", params: [node], result: node }, limits);
    const leaf = { children: [] };
    const pair = { children: [leaf, leaf] };
    expect(() => tree.encode([{ children: [pair, pair] }])).toThrow("exceeds 3 recursive records");
    expect(tree.decode(tree.encode([pair]).arg0)).toStrictEqual(pair);
    const rows: ValueType = { kind: "slice", element: { kind: "struct", fields: [] } };
    const list = bind({ name: "Rows", params: [rows], result: rows }, limits);
    const values = [{}, {}, {}, {}];
    expect(list.decode(list.encode([values]).arg0)).toStrictEqual(values);
  });

  test("recursive expansion includes nullable entries and the bytes copied at each occurrence", () => {
    const ref = { kind: "pointer", element: { kind: "ref", ref: 1 } } as const;
    const node: ValueType = {
      kind: "struct",
      ref: 1,
      fields: [
        { name: "items", value: { kind: "slice", element: ref } },
        { name: "byKey", value: { kind: "map", key: { kind: "string" }, element: ref } },
        { name: "data", value: { kind: "bytes" } },
        { name: "text", value: { kind: "string" } },
      ],
    };
    const flat = { kind: "slice", element: { kind: "int32" } } as const;
    const codec = bind(
      { name: "Send", params: [node, flat], result: { kind: "void" } },
      { ...rules, maxRecursiveSlots: 18, maxRecursiveBytes: 10 },
    );
    const leaf = { items: [null], byKey: { a: null }, data: new Uint8Array(2), text: "\u00e9" };
    const pair = { items: [leaf, leaf], byKey: {}, data: null, text: "" };
    expect(() => codec.encode([pair, Array(20).fill(0)])).not.toThrow();
    expect(() =>
      codec.encode([
        {
          ...pair,
          byKey: {
            get b() {
              throw new Error("over-limit entry read");
            },
          },
        },
        [],
      ]),
    ).toThrow("fields and collection entries");
    expect(() => codec.encode([{ ...pair, text: "!" }, []])).toThrow("bytes of text");
    expect(() => codec.encode([{ ...pair, data: new Uint8Array(1) }, []])).toThrow("bytes of text");
  });

  test("typed map entries count even when their recursive values are null", () => {
    const rows: ValueType = {
      kind: "map",
      key: { kind: "int32" },
      element: { kind: "pointer", element: { kind: "ref", ref: 1 } },
    };
    const node: ValueType = { kind: "struct", ref: 1, fields: [{ name: "rows", value: rows }] };
    const codec = bind(
      { name: "Send", params: [node], result: { kind: "void" } },
      { ...rules, maxRecursiveSlots: 2 },
    );
    const table = new Map([[1, null]]);
    expect(() => codec.encode([{ rows: table }])).not.toThrow();
    table.set(2, null);
    expect(() => codec.encode([{ rows: table }])).toThrow("fields and collection entries");
  });
});
