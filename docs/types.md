# Go and TypeScript values

## Return values and errors

Use `await` for every imported function. If Go returns several values,
destructure them in declaration order. A trailing `error` determines whether
the promise resolves or rejects.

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

A single result, including `(T, error)` on success, resolves to the value
itself. A function returning nothing or only `error` gives `Promise<void>`.

Leave a leading `context.Context` out of the TypeScript call. The worker
supplies it so Go can observe [cancellation](workers.md#call-deadlines).
Pass typed variadic parameters as separate arguments. Omitting the tail
passes a nil slice.

## Numeric values

| Go parameter                                                          | JavaScript argument | Example |
| --------------------------------------------------------------------- | ------------------- | ------- |
| `int8`, `int16`, `int32`, `uint8`, `uint16`, `uint32`, `byte`, `rune` | `number`            | `42`    |
| `int`, `uint`, `int64`, `uint64`                                      | `bigint`            | `42n`   |
| `float32`, `float64`                                                  | `number`            | `0.5`   |

Use bigint literals directly to preserve precision. Integer arguments
must fit the Go type, including the worker's native word size for `int`
and `uint`. Go arithmetic keeps its usual semantics.

Results are primitives with TypeScript brands. For example, an `int32` result
is assignable to `number`, and arithmetic produces a plain number. Import
`int32` from `go-content-mapper/types` to check a value explicitly. Named
records accept primitive fields by default and expose branded fields on return.

Finite `float32` inputs round to single precision and
are rejected if rounding would produce infinity or turn a nonzero value into
zero. Both float types support explicit infinities and NaN.

## Time values

Pass `time.Time` as an RFC 3339 string with up to nine fractional digits and
`time.Duration` as a signed 64-bit bigint in nanoseconds. Results use the
`Time` and `Duration` types from `go-content-mapper/types`. Timestamps preserve
the instant and minute-resolution offset. Zone names and monotonic readings
are lost. Go rejects invalid dates and unrepresentable offsets.

## Collections and pointers

| Go                      | TypeScript                  |
| ----------------------- | --------------------------- |
| `[]byte`, `[]uint8`     | `Uint8Array \| null`        |
| `[]T`                   | `Array<T> \| null`          |
| `[N]T`                  | `Array<T> & { length: N }`  |
| `map[string]T`          | `Record<string, T> \| null` |
| `*T` for non-nullable T | `T \| null`                 |

Pass `null` for a nil slice and `[]` for an empty slice of ordinary values.
For an empty byte slice, use `new Uint8Array(0)`. Use plain objects for
maps. Map keys can also be named types with an underlying string type.

Calls copy values across the process boundary. To see a Go mutation in
JavaScript, return the updated value. Pointer identity stays local to Go.
Pointers to nullable values, recursive types and non-string map keys are
unsupported.

## Structs

Use the field name from the Go JSON tag when present. For example,
`json:"count,omitempty"` still requires a `count` property even when it is
zero. The same applies to `omitzero`. Concrete generic records such as
`sql.Null[int32]` expose their instantiated fields.

Untagged embedded value records promote their exported fields. An explicit
name or a pointer embedding keeps a nested property so nil stays visible.
Duplicate mapped property names are rejected.

Opaque named structs with no exported or embedded fields can round-trip as
strings when they declare both Go text methods and use a pointer receiver for
`UnmarshalText`. Examples include `netip.Addr` and `big.Int`. Go validates
their text format. A `*big.Int` accepts a string or null.
