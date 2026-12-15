import type { Value } from "./signature.js";
import type { Codec } from "./codec.js";
import { checkedKey, checkedList, checkedMap, checkedObject, present, type Path } from "./validation.js";

// Protobuf repeated elements cannot be absent. An optional field inside
// each entry preserves nil values separately from zero or empty values.
function repeatedElement(element: Codec): Codec {
  if (!element.nullable) {
    return element;
  }

  return {
    encode: (value, path) => ({ field0: element.encode(value, path) }),
    decode(value, path) {
      const entry = checkedObject(value, path);
      return element.decode(present(entry, "field0"), path);
    },
  };
}

// Array.map skips holes. Every slot of a Go array or slice must be present,
// including explicit nulls for nullable elements.
function convertItems<T>(
  items: readonly unknown[],
  path: Path,
  convert: (item: unknown, path: Path) => T,
): T[] {
  const result: T[] = [];
  const size = items.length;

  for (let i = 0; i < size; i++) {
    path.parts.push(i);
    if (!Object.hasOwn(items, i)) {
      throw new TypeError(`${path} is required`);
    }

    result.push(convert(items[i], path));
    path.parts.pop();
  }

  return result;
}

export function list(element: Codec, length?: number): Codec {
  const item = repeatedElement(element);

  return {
    encode(value, path) {
      path.checkDepth();
      const items = checkedList(value, path, length);
      path.countSlots(items.length);
      return { values: convertItems(items, path, item.encode) };
    },

    decode(value, path) {
      path.checkDepth();
      const message = checkedObject(value, path);
      const items = checkedList(message.values, path, length);
      return convertItems(items, path, item.decode);
    },
  };
}

type Key = number | bigint | boolean;

export function keyedMap(check: (key: unknown, path: Path) => Key, element: Codec): Codec {
  return {
    encode(value, path) {
      path.checkDepth();
      // The native iterator accepts maps from other realms and rejects lookalikes.
      let iterator: IterableIterator<[unknown, unknown]>;
      try {
        iterator = Map.prototype.entries.call(value);
      } catch {
        throw new TypeError(`${path} must be a Map or null`);
      }

      // Snapshot the entries before reading any element getters that could mutate the map.
      path.countSlots(Reflect.get(Map.prototype, "size", value));
      const entries = Array.from(iterator);
      const values = entries.map(([rawKey, item]) => {
        const key = check(rawKey, path);
        path.parts.push(key);
        const field0 = element.encode(item, path);
        path.parts.pop();
        return { field0, field1: key };
      });
      return { values };
    },

    decode(value, path) {
      path.checkDepth();
      const entries = checkedList(checkedObject(value, path).values, path);
      const result = new Map<Key, Value>();
      for (const item of entries) {
        const entry = checkedObject(item, path);
        const key = check(present(entry, "field1"), path);
        if (result.has(key)) {
          throw new TypeError(`${path} has duplicate map key ${key}`);
        }
        path.parts.push(key);
        result.set(key, element.decode(present(entry, "field0"), path));
        path.parts.pop();
      }
      return result;
    },
  };
}

export function dictionary(element: Codec): Codec {
  return {
    encode(value, path) {
      path.checkDepth();
      const entries = path.entries(checkedMap(value, path));
      const values = entries.map(([rawKey, item]) => {
        const key = checkedKey(rawKey, path);
        path.parts.push(key);
        const field0 = element.encode(item, path);
        path.parts.pop();
        return { field0, field1: key };
      });

      return { values };
    },

    decode(value, path) {
      path.checkDepth();
      const message = checkedObject(value, path);
      const entries = checkedList(message.values, path);

      const result: Record<string, Value> = {};
      for (const item of entries) {
        const entry = checkedObject(item, path);
        const key = checkedKey(present(entry, "field1"), path);
        if (Object.hasOwn(result, key)) {
          throw new TypeError(`${path} has duplicate map key ${JSON.stringify(key)}`);
        }

        path.parts.push(key);
        const value = element.decode(present(entry, "field0"), path);
        path.parts.pop();

        // Define an own property even for "__proto__", just like Object.fromEntries.
        Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
      }
      return result;
    },
  };
}
