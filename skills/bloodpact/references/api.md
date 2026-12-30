# bloodpact API Reference

## Exporting functions

- `@derive(bloodpact.Export)` exports a `pub fn`.
- `@derive(bloodpact.Async)` exports it as a function that returns a `Promise`.

Each derive writes `f.node`, which handles a call, and `f.node_op`, which describes the function. `bloodpact build` finds every derived function and generates the entry points that call them, so no other file should define `bloodpact_dispatch` or `napi_register_module_v1`.

| Blood | TypeScript | Notes |
|---|---|---|
| `bool`, `str` | `boolean`, `string` | |
| `f32`, `f64` | `number` | |
| Integers up to 32 bits | `number` | Fractions and out-of-range values throw `TypeError` |
| `i64`, `u64` | `bigint` | Out-of-range values throw `TypeError` |
| `Vec<u8>`, `[u8]` | `Uint8Array` in, `Buffer` out | Copied |
| `Vec<T>`, `[T]` | `T[]` | Slices are for whole parameters |
| `[T; N]` | `T[]` | Results only |
| `(A, B)` | `[A, B]` | |
| `Option<T>` | `T \| undefined` | `null` is accepted; absent fields are omitted |
| Struct | `interface` | Callers can leave out fields that have defaults |
| Enum | Union | A variant without fields is a string, such as `"pixelLimit"`. One with fields is an object tagged with `$`; positional fields are `_0`, `_1` |
| `type Size = u32 where self > 0` | The base type | Values that break the rule throw `TypeError` |
| `()` | `void` | |
| `bloodpact.Value` | `unknown` | Passed through unread |

A type used by a function's arguments and by a result becomes two interfaces when they differ, such as `Options` for results and `OptionsInput` for arguments. When two types share a name, the second gets its namespace in front, so `image.Error` is `ImageError`.

## Types (`namespace bloodpact`)

- `Value { pub raw: u64 }` (`Copy, Eq`): opaque `napi_value` handle.
- `Kind` (`Copy, Eq`): `Undefined | Null | Boolean | Number | String | Symbol | Object | Function | External | BigInt`.
- `Error`:
  - `Error.message(text: str)` -> throws JS `Error`
  - `Error.type_error(text: str)` -> throws JS `TypeError`
  - `Error.napi_status(status: i32, context: str)` -> throws JS `Error`
  - `Error.Thrown { path, code, message, value }` -> throws a `BloodError`. Generated code creates it from declared failures; an exhaustive `match` on `Error` must handle it.
- `Deferred { pub raw: u64 }` and `PromisePair { pub deferred: Deferred, pub promise: Value }`.

## `bloodpact.Node` Service Operations

Functions that use it declare `needs { bloodpact.Node }`. Every op fails with `{ bloodpact.Error }`.

### Constructors
- `undefined() -> Value`
- `null() -> Value`
- `boolean(v: bool) -> Value`
- `int64(v: i64) -> Value`
- `number(v: f64) -> Value`
- `bigint_i64(v: i64) -> Value`
- `bigint_u64(v: u64) -> Value`
- `string(s: str) -> Value`
- `object() -> Value`
- `array(len: u64) -> Value`
- `buffer(bytes: [u8]) -> Value` (copies into a new Node `Buffer`)
- `external(handle: u64) -> Value`

### Inspection & Extraction
- `type_of(val: Value) -> Kind`
- `is_array(val: Value) -> bool`
- `is_buffer(val: Value) -> bool`
- `is_uint8_array(val: Value) -> bool`
- `as_bool(val: Value) -> bool`
- `as_i64(val: Value) -> i64`
- `as_f64(val: Value) -> f64`
- `as_bigint_i64(val: Value) -> Option<i64>` (`.None` if it does not fit)
- `as_bigint_u64(val: Value) -> Option<u64>` (`.None` if it does not fit)
- `as_str(val: Value) -> str`
- `as_bytes(val: Value) -> Vec<u8>`
- `as_external(val: Value) -> u64`

### Objects & Arrays
- `set(obj: Value, key: str, val: Value)`
- `get(obj: Value, key: str) -> Value`
- `has(obj: Value, key: str) -> bool`
- `array_len(arr: Value) -> u64`
- `array_get(arr: Value, idx: u64) -> Value`
- `array_set(arr: Value, idx: u64, val: Value)`

### Promises
- `promise() -> PromisePair`
- `resolve_deferred(deferred: Deferred, val: Value)`
- `reject_deferred(deferred: Deferred, message: str)`

## Patterns

### Owned Native State (`std.hot` + `External`)

Pass the handle to JavaScript as a `bloodpact.Value`. JavaScript must call `drop`; garbage collection does not free the state.

```blood
@derive(Copy)
priv struct Counter { count: i32 }

@derive(bloodpact.Export)
pub fn create(start: i32) -> bloodpact.Value needs { bloodpact.Node } fails { bloodpact.Error } {
    bloodpact.Node.external(std.hot.box_new(Counter { count: start }))?
}

@derive(bloodpact.Export)
pub fn add(counter: bloodpact.Value, delta: i32) -> i32 needs { bloodpact.Node } fails { bloodpact.Error } {
    let next = std.hot.try_with_box_mut<Counter, i32>(bloodpact.Node.as_external(counter)?) { mut c =>
        c.count += delta
        c.count
    }
    next ?? fail bloodpact.Error.message("Counter has been dropped")
}

@derive(bloodpact.Export)
pub fn drop(counter: bloodpact.Value) -> bool needs { bloodpact.Node } fails { bloodpact.Error } {
    std.hot.try_box_drop<Counter>(bloodpact.Node.as_external(counter)?)
}
```
