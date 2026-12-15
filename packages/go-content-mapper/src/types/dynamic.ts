import { fromJson, isMessage, toJson } from "@bufbuild/protobuf";
import { ValueSchema } from "@bufbuild/protobuf/wkt";
import type { RuntimeRules } from "./signature.js";
import type { Codec } from "./codec.js";
import type { DynamicValue } from "./index.js";
import { checkedKey, checkedMap, type Path } from "./validation.js";

// Snapshot getters once before handing the data to protobuf. Its JSON
// converters accept class instances and numbers outside the safe range.
function snapshot(value: unknown, path: Path, parents: Set<object>, limits?: RuntimeRules): DynamicValue {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError(`${path} must be finite and within the safe integer range`);
    }
    return value;
  }
  if (typeof value === "string" && value.isWellFormed()) {
    path.countBytes(value);
    return value;
  }
  if (typeof value !== "object") {
    throw new TypeError(`${path} is not a supported dynamic value`);
  }
  path.checkDepth();
  if (limits !== undefined) {
    path.enterRecord(limits);
  }
  if (parents.has(value)) {
    throw new TypeError(`${path} is cyclic`);
  }
  if (
    Object.getOwnPropertySymbols(value).some((key) => Object.prototype.propertyIsEnumerable.call(value, key))
  ) {
    throw new TypeError(`${path} has a symbol key`);
  }

  parents.add(value);
  if (Array.isArray(value)) {
    const items: DynamicValue[] = [];
    const size = value.length;
    path.countSlots(size);
    for (const key of Object.keys(value)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= size || String(index) !== key) {
        throw new TypeError(`${path} has a non-index property`);
      }
    }
    for (let i = 0; i < size; i++) {
      path.parts.push(i);
      if (!Object.hasOwn(value, i)) {
        throw new TypeError(`${path} is required`);
      }
      items.push(snapshot(value[i], path, parents, limits));
      path.parts.pop();
    }
    parents.delete(value);
    if (limits) {
      path.leaveRecord();
    }
    return items;
  }

  const entries = path.entries(checkedMap(value, path)).map(([key, child]) => {
    path.parts.push(checkedKey(key, path));
    const result = snapshot(child, path, parents, limits);
    path.parts.pop();
    return [key, result] as const;
  });
  parents.delete(value);
  if (limits) {
    path.leaveRecord();
  }
  return Object.fromEntries(entries);
}

export function dynamic(limits: RuntimeRules): Codec {
  return {
    encode(value, path) {
      // Buf counts the outer message and scalar leaf in addition to containers.
      return fromJson(ValueSchema, snapshot(value, path, new Set(), limits), {
        recursionLimit: path.maxDepth + 2,
      });
    },
    decode(value, path) {
      if (!isMessage(value, ValueSchema)) {
        throw new TypeError(`${path} must be a protobuf Value`);
      }
      return snapshot(toJson(ValueSchema, value), path, new Set());
    },
  };
}
