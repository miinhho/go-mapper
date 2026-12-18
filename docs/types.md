# Go and TypeScript values

Start with the Go signature. It tells you whether to
[await a result](#return-values-and-errors) or [read a stream](#iterating-over-go-results).
For arguments, look up [numbers](#numeric-values), [time](#time-values),
[collections and pointers](#collections-and-pointers), [structs](#structs),
[JSON](#json-values) or [`any`](#dynamic-values).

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
  if (--remaining === 0) {
    break;
  }
}
```

Breaking out of the loop cancels the Go context. Check `ctx.Done()` when
waiting for an event and stop producing values when `yield` returns
`false`. If you call `next()` yourself, call `return()` when you stop
reading.

Finish one read before starting another. The [stream timeout](workers.md#call-deadlines)
applies both while waiting for an event and between reads. For a subscription
that may stay quiet, [pass an abort signal](workers.md#time-between-stream-events)
with `timeout: { stream: false }` so you can stop a pending read.

## Streaming input into Go

Pass an `AsyncIterable<T>` for an `iter.Seq[T]` or `iter.Seq2[T, error]` parameter.
For example, given `func Import(rows iter.Seq[string]) error`, you can pass
an async generator or a Go result stream directly.

```ts
async function* names() {
  yield "Ada";
  yield "Lin";
}

await Import(names());
```

Each Go iteration requests one item. An empty input runs the loop zero
times. When Go breaks early, the mapper calls the iterator's `return()` if
available. Cancellation or worker exit also requests cleanup. A pending
`next()` may still need its own signal to interrupt a blocked read.

If the producer throws, a `Seq2` receives one final pair with the zero
value of `T` and a non-nil error. For a `Seq`, the call rejects with the
producer's error. The mapper requests cleanup of the failed iterator
before Go receives the error. An item of the wrong type always fails the call.

## Reporting progress

Given `func ImportRows(rows []string, progress func(int32)) int32`,
pass the callback in the same argument position.

```ts
const total = await ImportRows(["Ada", "Lin"], (count) => {
  console.log(`Imported ${count} rows`);
});
```

Go waits for each callback to finish, including asynchronous work returned
as a promise. Sequential calls run in order. Calls from different goroutines
can overlap, and each receives its own result.

### Returning a value to Go

For `func Scan(accept func(string) (bool, error)) int32`, return a boolean
or a promise for one. Return a tuple for multiple results, in Go declaration
order, omitting the trailing error.

```ts
const matches = await Scan(async (name) => name.startsWith("A"));
```

If the callback throws or rejects, Go receives the message as a trailing
`error` when the callback declares one. Go can handle it and continue.
Otherwise the outer call rejects with the original reason. A return value
that violates the Go type always fails the outer call.

### Listening after registration returns

Ordinary callbacks expire when the function or its result stream finishes.
Go waits for callbacks already in progress. Late calls return zero values
and, when available, a cancellation error.

For a Go API such as `func Register(handler func(string))`, wrap the
handler if it should keep receiving events after `Register` returns.

```ts
import { createListener } from "go-content-mapper";

const listener = createListener();
await Register(listener.wrap((event) => console.log(event)));
// When the UI closes or the subscription ends
listener.close();
const { error } = await listener.closed;
if (error) console.error(error);
```

An active listener keeps Node running. Closing it stops delivery to all
handlers wrapped by that listener. Go stops waiting for their results.
JavaScript already running can finish, and its late results are ignored.
Call your Go API's unregister function separately if it stores handlers.

`closed` resolves with an error on worker exit, timeout, an invalid return
value or a callback failure that Go cannot receive as a trailing error.
For example, if Go rejects a returned string in `UnmarshalText` after
registration, check `closed` for the conversion error. Register a new
listener after restarting a worker.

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

Import an exported Go constant by name and use it directly. If you change
its value, [reload the module](development.md#constants-and-exports) to see the new value.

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

When you need an explicit annotation, import the Go type for inputs and
use `FromGo<T>` for results. For example, given
`func User(id UserID) UserID` in `users.go`, you can annotate both sides of the call.

```ts
import { User, type UserID } from "./users.go";
import type { FromGo } from "go-content-mapper/types";

const input: UserID = 42n;
const saved: FromGo<UserID> = await User(input);
```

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
For example, suppose `Names` accepts and returns `map[int64]string`.
You can pass plain bigints as keys. To look up a key in the result, use
the `int64` constructor or a key from the returned map.

```ts
import { int64 } from "go-content-mapper/types";

const names = await Names(new Map([[9007199254740993n, "Ada"]]));
const name = names?.get(int64(9007199254740993n));
```

Use `new Map()` for an empty map with integer or boolean keys.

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

Dynamic arrays and objects count toward the same
[size limits as recursive structs](#recursive-structs-and-size-limits).
If two properties point to the same array, the mapper copies and counts
it twice.

## Structs

Pass an object with the exported field names, using the name in the Go
JSON tag when present. A field tagged `json:"-"` is excluded.
A field tagged `json:"count,omitempty"` still requires a `count` property,
even when its value is zero. The same rule applies to `omitzero`.

For example, pass `{ count: 0, Name: "Ada" }` for this struct.

```go
type Entry struct {
    Count int32 `json:"count,omitempty"`
    Name  string
    Note  string `json:"-"`
}
```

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

### Recursive structs and size limits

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
