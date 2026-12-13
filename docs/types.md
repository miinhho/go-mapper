# Go and TypeScript values

Go functions returning no values or only `error` become `Promise<void>`.
A non-nil trailing error rejects the promise. Multiple values resolve to a
tuple in declaration order, excluding that trailing error. A leading
`context.Context` is supplied by the worker for the lifetime of the request.
Go code can observe cancellation via `ctx.Done()`. Typed variadic parameters
accept separate arguments. Omitting the tail passes a nil slice.

## Numeric values

Pass ordinary numbers for signed and unsigned integers up to 32 bits, and
bigints for `int`, `uint`, `int64` and `uint64`. Use bigint literals directly
to preserve precision. The worker checks the native word size. Integer
arguments are checked before conversion. Go arithmetic keeps its usual semantics.

Results are primitives with TypeScript brands. For example, an `int32` result
is assignable to `number`, and arithmetic produces a plain number. Import
`int32` from `go-content-mapper/types` to check a value explicitly. Named
records accept primitive fields by default and expose branded fields on return.

Floats use numbers. Finite `float32` inputs round to single precision and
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

Maps also accept keys defined with an underlying string type. Concrete
generic records such as `sql.Null[int32]` expose their instantiated fields.

Untagged embedded value records promote their exported fields. An explicit
name or a pointer embedding keeps a nested property so nil stays visible.
Duplicate mapped property names are rejected.

Opaque named structs with no exported or embedded fields can round-trip as
strings when they declare both Go text methods and use a pointer receiver for
`UnmarshalText`. Examples include `netip.Addr` and `big.Int`. Go validates
their text format. A `*big.Int` accepts a string or null.

Struct fields with JSON tags keep their mapped names. `omitempty` and
`omitzero` leave the fields required, including when passing zero values.

Use plain objects for maps and explicit `null` for nil. Calls copy values
across the process boundary. Pointer identity and mutations are local to
the worker. Pointers to nullable values, recursive types and non-string
map keys are unsupported.

See [worker deadlines](workers.md#call-deadlines) for cancellation behavior.
