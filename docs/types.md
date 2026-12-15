# Go and TypeScript values

## Return values and errors

For ordinary Go functions, the call returns a promise. A non-nil trailing
`error` rejects the promise. On success, the mapper omits the error.
If several values remain, destructure them in declaration order.

```go
// src/math/divide.go
package math

import "errors"

func Divide(a, b int32) (int32, int32, error) {
    if b == 0 {
        return 0, 0, errors.New("division by zero")
    }
    return a / b, a % b, nil
}
```

```ts
// src/main.ts
import { Divide } from "./math/divide.go";

const [quotient, remainder] = await Divide(17, 5); // 3, 2
try {
  await Divide(17, 0);
} catch (error) {
  if (error instanceof Error) {
    console.log(error.message); // division by zero
  }
}
```

For one result, including `(T, error)` on success, `await` gives you the
value directly. A function returning nothing or only `error` gives
`Promise<void>`.

Leave a leading `context.Context` out of the TypeScript call. The worker
supplies it so Go can observe [cancellation](workers.md#call-deadlines).
Pass variadic arguments separately. For example, call
`func Sum(ctx context.Context, values ...int32) int32` with
`await Sum(1, 2, 3)`. Calling `await Sum()` passes a nil slice.

## Iterating over Go results

Use `for await` when a Go function returns `iter.Seq[T]` or
`iter.Seq2[T, error]`. Each iteration gives you one value. A non-nil error
stops the loop and throws at the point where you read the next value.

```go
// src/events.go
package events

import (
    "context"
    "iter"
    "time"
)

func Ticks(ctx context.Context) iter.Seq[string] {
    return func(yield func(string) bool) {
        ticker := time.NewTicker(time.Second)
        defer ticker.Stop()
        for {
            select {
            case <-ctx.Done():
                return
            case t := <-ticker.C:
                if !yield(t.Format(time.RFC3339)) {
                    return
                }
            }
        }
    }
}
```

```ts
import { Ticks } from "./events.go";

let remaining = 3;
for await (const time of Ticks()) {
  console.log(time);
  if (--remaining === 0) break;
}
```

Breaking out of the loop cancels the Go context. Check `ctx.Done()` when
waiting for an event and stop producing values when `yield` returns
`false`. If you call `next()` yourself, call `return()` when you stop
reading.

A subscription can wait indefinitely for its next event. Once you receive
a value, request the next one within the [call timeout](workers.md#call-deadlines)
or the mapper cancels the subscription. Finish one read before starting
another. Each worker can serve up to 15 simultaneous streams.

## Reporting progress

To report progress while a function runs, give it a parameter such as
`progress func(int32)`. Pass a callback in the corresponding argument
position in TypeScript.

```ts
const total = await ImportRows(rows, (count) => {
  console.log(`Imported ${count} rows`);
});
```

The mapper runs callbacks in order and waits for an asynchronous callback
to finish before delivering the next update. If the callback throws or
rejects, the call rejects and the worker cancels the Go context. Go cannot
use a callback's return value.

## Numeric values

| Go parameter                                                          | JavaScript argument | Example |
| --------------------------------------------------------------------- | ------------------- | ------- |
| `int8`, `int16`, `int32`, `uint8`, `uint16`, `uint32`, `byte`, `rune` | `number`            | `42`    |
| `int`, `uint`, `int64`, `uint64`                                      | `bigint`            | `42n`   |
| `float32`, `float64`                                                  | `number`            | `0.5`   |

Use a bigint literal such as `9007199254740993n` to keep large integers
exact. Converting a rounded `number` to `bigint` cannot recover lost digits.
Integer arguments must fit the Go type, including the worker's native word
size for `int` and `uint`. Go arithmetic keeps its usual semantics.

TypeScript tracks the Go type of a numeric result with a brand. For example,
the quotient above has type `int32`. You can assign it to a `number`,
but `quotient + 1` has type `number`. To check that a calculated value
still fits and get an `int32` back, use the matching constructor.

```ts
import { int32 } from "go-content-mapper/types";

const next = int32(quotient + 1);
```

For `float32`, the mapper rounds to single precision. It rejects a finite
input if rounding would produce infinity or turn a nonzero value into
zero. Both float types accept explicit infinities and NaN.

## Importing constants

Import an exported Go constant by name and use it directly.

```ts
import { Active, SaveState } from "./status.go";

await SaveState(Active);
```

A constant has its declared Go type. For example, if `Active` has type
`State` and `State` is defined as `int32`, you can also call `SaveState(42)`.
The constants do not restrict `State` to a fixed set of values.

Untyped integers become JavaScript numbers within the safe integer range
and bigints outside it. An untyped floating-point constant must be exactly
representable as a JavaScript number. To choose how a fraction should be
rounded, give the constant a Go type such as `float64`.

## Defined scalar types

If Go declares `type UserID int64` and `type ProductID int64`, you can
pass a bigint literal such as `42n` to either parameter. Once a function
returns a `UserID`, TypeScript rejects it where a `ProductID` is expected,
including inside a struct or slice. An alias such as `type ID = UserID`
still accepts the same values as `UserID`. Types declared separately in
different packages remain distinct even when their names match.

## Time values

Pass a `time.Time` as an RFC 3339 string such as
`"2024-02-29T17:00:00.123456789+05:30"`. Use up to nine fractional digits.
A `time.Duration` is a signed 64-bit bigint in nanoseconds, so pass
`1_000_000n` for one millisecond.

Results use the `Time` and `Duration` types from `go-content-mapper/types`.
Timestamps retain the instant and the offset in whole minutes. Zone names
and monotonic readings are lost. Go rejects invalid dates and offsets
that RFC 3339 cannot represent.

## Collections and pointers

| Go                      | TypeScript                       |
| ----------------------- | -------------------------------- |
| `[]byte`, `[]uint8`     | `Uint8Array \| null`             |
| `[]T`                   | `Array<T> \| null`               |
| `[N]T`                  | `Array<T> & { length: N }`       |
| `map[string]T`          | `Record<string, T> \| null`      |
| `map[int64]T`           | `Map<bigint, T> \| null` (input) |
| `map[bool]T`            | `Map<boolean, T> \| null`        |
| `*T` for non-nullable T | `T \| null`                      |

Use `null` for a nil slice, map or pointer. To pass an empty collection,
use `[]` for an ordinary slice, `new Uint8Array(0)` for a byte slice or
`{}` for a string-keyed map. Supply every array slot, even if its value is `null`.

Use a plain object for a map with string keys, including named string
types. For integer or boolean keys, use a JavaScript `Map`. Choose the
same key type you would pass to a [numeric parameter](#numeric-values).
For example, pass `new Map([[9007199254740993n, "Ada"]])` to
`map[int64]string`. A nil map is `null`, and an empty map with integer
keys is `new Map()`. Numeric
keys on returned maps carry their Go type. To look up an entry, use a key
from the map or a value of the same Go type.

Go receives a copy of each argument. If Go modifies it, return the updated
value to see the change in JavaScript. Pointer identity stays local to Go.
Pointers to nullable values such as `*[]int32` are unsupported.

## JSON values

Pass `json.RawMessage` as a `Uint8Array` containing valid UTF-8 JSON.
The mapper preserves whitespace, duplicate keys and number spellings.
Use `null` for a nil slice and `new TextEncoder().encode("null")` for a
document containing JSON null.

Pass `json.Number` as a string such as `"9007199254740993"` or `"1.00e2"`.
Go checks the number syntax and preserves its spelling.

A named struct with no exported or embedded fields can use a JSON
string if it declares both `MarshalJSON` and `UnmarshalJSON` and uses a
pointer receiver for `UnmarshalJSON`. If it also supports the text
mapping described under [structs](#structs), use the text format.

## Dynamic values

For `any` or `interface{}`, pass `null`, a boolean, a string, a finite
number, an array or a plain object with string keys. You can nest these
values. For example, `{ tags: ["go"], count: 3 }` reaches Go as
`map[string]any`. Arrays become `[]any` and numbers become `float64`.

The mapper rejects cycles, sparse arrays and numbers outside JavaScript's
safe integer range. For larger integers, declare an explicit Go type such
as `int64` and pass a bigint. When returning a dynamic value from Go, use
the same collection types. Use a concrete return type for a struct or a
typed slice.

Dynamic arrays and objects share the [limits for recursive structs](#structs)
on node counts, entries and payload bytes. If two properties point to the same array, the mapper
copies and counts it twice.

## Structs

Recursive structs can represent trees. For a field such as
`Children []*Node`, pass `null` for a nil slice, `[]` for a leaf with an
empty slice, or an array of nodes. Elements can be `null`. A child cannot
refer back to its parent. Use IDs to represent links that form a cycle.

Keep values within 128 nested structs, maps and arrays. The mapper copies
shared nodes each time they appear. For example, two references to the
same leaf count as two nodes toward the limit of 65,536 recursive records
across all arguments or in a single return value.

Within those records, the mapper allows a total of 262,144 struct fields,
array elements and map entries, including `null` values. Strings (including
map keys) and byte slices can total up to 64 MiB, with strings measured in
UTF-8. These limits apply to the expanded tree, so use IDs for large
shared subtrees.

Pass an object with the exported field names, using the name in the Go
JSON tag when present. A field tagged `json:"-"` is excluded.
A field tagged `json:"count,omitempty"` still requires a `count` property,
even when its value is zero. The same rule applies to `omitzero`.

Named structs accept primitive input fields by default. Numeric fields
on the result carry their Go brands. For example, a `sql.Null[int32]`
accepts `{ V: 42, Valid: true }` and returns an object with an `int32`
field named `V`. You must supply both fields, even when `Valid` is false.

An embedded struct contributes its exported fields directly to the
enclosing object. An explicit JSON name or an embedded pointer keeps the
struct nested, so a nil pointer can appear as `null`. The mapper rejects
duplicate property names.

Some Go structs use a string representation. Pass `netip.Addr` as an IP
address string and `*big.Int` as an integer string or `null`. Go validates
the text and may normalize it on return. For a named struct to use this
mapping, it must have no exported or embedded fields, declare both
`MarshalText` and `UnmarshalText`, and use a pointer receiver for
`UnmarshalText`.
