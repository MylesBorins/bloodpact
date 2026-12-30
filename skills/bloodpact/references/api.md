# bloodpact API Reference

## Typed exports

`@derive(bloodpact.Api)` on service `T` generates:

- `T.Node.dispatch(env, info) -> u64`, which needs `bloodpact.sys.Napi` and `T`.
- `T.Node.register(env, exports) -> u64`, which needs `bloodpact.sys.Napi`.
- `T.Node.ops() -> Vec<bloodpact.Op>`, a description of every export. `bloodpact.dts(ops)` renders it as TypeScript.

`@derive(bloodpact.Data)` on a struct or enum lets it cross to JavaScript.

| Blood | TypeScript | Notes |
|---|---|---|
| `bool`, `str` | `boolean`, `string` | |
| `f32`, `f64` | `number` | |
| Integers up to 32 bits | `number` | Fractions and out-of-range values throw `TypeError` |
| `i64`, `u64` | `bigint` | Out-of-range values throw `TypeError` |
| `Vec<u8>` | `Uint8Array` | Copied; results are Node `Buffer`s |
| `Vec<T>` | `T[]` | |
| `Option<T>` | `T \| undefined` | `null` is accepted; absent fields are omitted |
| Struct deriving `bloodpact.Data` | `interface` | |
| Enum deriving `bloodpact.Data` | Union tagged with `$` | Variants without fields are strings; positional fields are `_0`, `_1` |
| `()` | `void` | |
| `bloodpact.Value` | `unknown` | Passed through unread |

`@bloodpact.async` before an operation runs it on libuv's thread pool and returns a `Promise`. Any `Data` type works except those containing `bloodpact.Value`. The layer is created again on the worker thread for each call, and `bloodpact.Node` calls in it fail.

A layer that calls `bloodpact.Node` declares `needs { bloodpact.Node }`, and `dispatch` provides `bloodpact.Live(env, info)` before it:

```blood
provide { bloodpact.sys.Napi, bloodpact.Live(env, info), Addon.Live } { Addon.Node.dispatch(env, info) }
```

## Types (`namespace bloodpact`)

- `Value { pub raw: u64 }` (`Copy, Eq`): opaque `napi_value` handle.
- `Kind` (`Copy, Eq`): `Undefined | Null | Boolean | Number | String | Symbol | Object | Function | External | BigInt`.
- `Error`:
  - `Error.message(text: str)` -> throws JS `Error`
  - `Error.type_error(text: str)` -> throws JS `TypeError`
  - `Error.napi_status(status: i32, context: str)` -> throws JS `Error`
  - `Error.Thrown { path: str, value: Js }` -> throws a `BloodError`. Derived code creates it from declared failures; an exhaustive `match` on `Error` must handle it.
- `Module { pub env: u64, pub exports: u64 }`: passed to `bloodpact.init`; call `m.export_fn("jsName", id)?`.
- `Deferred { pub raw: u64 }` and `PromisePair { pub deferred: Deferred, pub promise: Value }`.

## `bloodpact.Node` Service Operations

Every op fails with `{ bloodpact.Error }`.

### Arguments
- `argc() -> u64`
- `args() -> Vec<Value>`
- `arg(idx: u64) -> Value` (fails `TypeError` if missing)
- `arg_opt(idx: u64) -> Option<Value>` (`.None` if missing or `undefined`)
- `arg_str(idx: u64) -> str`
- `arg_i64(idx: u64) -> i64`
- `arg_f64(idx: u64) -> f64`
- `arg_bool(idx: u64) -> bool`
- `arg_str_vec(idx: u64) -> Vec<str>`
- `arg_bytes(idx: u64) -> Vec<u8>` (Node `Buffer`)
- `arg_external(idx: u64) -> u64`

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
- `string_array(items: Vec<str>) -> Value`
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

### Promises & Async Worker Pool
- `promise() -> PromisePair`
- `resolve_deferred(deferred: Deferred, val: Value)`
- `reject_deferred(deferred: Deferred, message: str)`
- `spawn_async_i64(label: str, op_id: u64, input: i64) -> Value`

## Patterns

### Owned Native State (`std.hot` + `External`)

Pass the handle to JavaScript as a `bloodpact.Value`. The layer needs `bloodpact.Node`, so `dispatch` also provides `bloodpact.Live(env, info)`.

```blood
@derive(Copy)
priv struct Counter { count: i32 }

@derive(bloodpact.Api)
pub service Counters {
    fn create(start: i32) -> bloodpact.Value fails { bloodpact.Error }
    fn add(counter: bloodpact.Value, delta: i32) -> i32 fails { bloodpact.Error }
    fn drop(counter: bloodpact.Value) -> bool fails { bloodpact.Error }
}

pub layer Counters.Live: Counters needs { bloodpact.Node } {
    fn create(start: i32) -> bloodpact.Value fails { bloodpact.Error } {
        bloodpact.Node.external(std.hot.box_new(Counter { count: start }))?
    }

    fn add(counter: bloodpact.Value, delta: i32) -> i32 fails { bloodpact.Error } {
        let handle = bloodpact.Node.as_external(counter)?
        let next = std.hot.try_with_box_mut<Counter, i32>(handle) { mut c =>
            c.count += delta
            c.count
        }
        next ?? fail bloodpact.Error.message("Counter handle has been dropped")
    }

    fn drop(counter: bloodpact.Value) -> bool fails { bloodpact.Error } {
        std.hot.try_box_drop<Counter>(bloodpact.Node.as_external(counter)?)
    }
}
```

### Background Work Registered by Hand

Use `@bloodpact.async` in an `Api` service where possible. `spawn_async_i64` serves addons that register exports with `m.export_fn`, and carries one `i64` each way.

```blood
priv fn sum_up_to(n: i64) -> i64 {
    let acc: i64 = 0
    let i: i64 = 1
    while i <= n {
        acc += i
        i += 1
    }
    acc
}

priv fn async_sum() -> bloodpact.Value needs { bloodpact.Node } fails { bloodpact.Error } {
    bloodpact.Node.spawn_async_i64("my_addon.asyncSum", 0, bloodpact.Node.arg_i64(0)?)?
}

@c_fn("bloodpact_async_i64_exec")
pub fn async_exec(_env: u64, data: u64) {
    bloodpact.handle_async_i64(data) { op_id, n =>
        match op_id {
            0 => sum_up_to(n)
            _ => 0
        }
    }
}

@c_fn("bloodpact_async_i64_complete")
pub fn async_complete(env: u64, status: i32, data: u64) {
    provide { bloodpact.sys.Napi } {
        bloodpact.complete_async_i64(env, status, data)
    }
}
```
