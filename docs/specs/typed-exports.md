# Spec: typed exports with `@derive(bloodpact.Api)`

Status: draft, 2026-12-29

## Summary

Declare an addon as a Blood `service`. `@derive(bloodpact.Api)` generates argument decoding, dispatch, registration, error mapping, and TypeScript declarations. Authors write normal Blood functions and JS callers get real types.

## Problem

Each export takes three hand-written steps today: read arguments by index, add a `match` arm, and register a name with the same numeric ID. Nothing checks that the ID and name agree. `index.d.ts` types every export as `(...args: unknown[]) => unknown`, because the CLI finds exports by scanning source text for `export_fn("`.

## Author experience

```blood
namespace my_addon

@derive(bloodpact.Data)
pub struct Size { width: u32, height: u32 }

@derive(bloodpact.Data)
pub struct BadImage { reason: str }

@derive(bloodpact.Api)
pub service Images {
    /// Reads the size of an encoded image.
    fn size(bytes: Vec<u8>) -> Size fails { BadImage }
}

pub layer Images.Live: Images {
    fn size(bytes: Vec<u8>) -> Size fails { BadImage } { ... }
}

@c_fn("bloodpact_dispatch")
pub fn dispatch(env: u64, info: u64) -> u64 {
    provide { bloodpact.sys.Napi, Images.Live } { Images.Node.dispatch(env, info) }
}

@export("napi_register_module_v1")
pub fn napi_register_module_v1(env: u64, exports: u64) -> u64 {
    provide { bloodpact.sys.Napi } { Images.Node.register(env, exports) }
}
```

Generated `index.d.ts`:

```ts
export interface Size { width: number; height: number }
export interface BadImage { reason: string }
/**
 * Reads the size of an encoded image.
 * @throws {BloodError} `my_addon.BadImage` with value `BadImage`
 */
export declare function size(bytes: Uint8Array): Size;
```

The two entry points stay in the author's package. A derive cannot emit `@c_fn` or `@export`, and Blood does not let a fetched package `provide` an `extern service` inside a `@c_fn`. `bloodpact new` writes them once; adding an export never changes them.

## Design

### Derives

* `bloodpact.Api` targets a service and emits `{T}.Node.ops`, `{T}.Node.register`, and `{T}.Node.dispatch`. IDs follow operation order and are never written by hand.
* `bloodpact.Data` targets a struct or enum and emits conversion to and from JS plus its TypeScript declaration.
* An unsupported type is a build error that names the operation and parameter.

Blood traits are pure, so `Data` cannot call Node. It converts between Blood types and `bloodpact.Js`, a plain value held in Blood memory, and describes each type with a `Shape`. bloodpact checks and reads JS arguments against the shape, and writes results back. The TypeScript output comes from the same shapes.

### Type mapping

| Blood | TypeScript | Rule |
|---|---|---|
| `bool`, `str` | `boolean`, `string` | |
| `f64` | `number` | |
| Integers up to 32 bits | `number` | Reject fractions and out-of-range values |
| `i64`, `u64` | `bigint` | Reject out-of-range values |
| `Vec<u8>` | `Uint8Array` | Copied; returns a `Buffer` |
| `Vec<T>` | `T[]` | |
| `Option<T>` | `T \| undefined` | `null` also accepted as input |
| `()` | `void` | |
| `Data` struct | `interface` | Field names become `camelCase`; an absent `Option` is omitted |
| `Data` enum | Tagged union on `$` | Fieldless variants are strings |
| `bloodpact.Value` | `unknown` | Escape hatch |

Operation and parameter names convert from `snake_case` to `camelCase`. A name collision is a build error.

### Errors

Bad arguments throw `TypeError` naming the parameter, such as `width: expected number, got string`. A declared failure throws an `Error` with `name: "BloodError"`, `type` (the full Blood name), and `value` (the converted payload). A string `message` field becomes the error's message. A failure must be a struct that derives `Data`. `bloodpact.Error` keeps its current behavior.

### CLI

`register` also attaches a non-enumerable `__bloodpact` property holding the export names and declaration text. `bloodpact build --esm` loads the new binary, reads that property, and writes `index.mjs` and `index.d.ts`. Addons without the property use the current scanner.

### Compatibility

`export_fn` and `bloodpact.Node` stay supported. A package uses `Api` or manual dispatch, not both; `bloodpact.Value` covers operations the mapping cannot express.

## Phases

1. **Spike (done).** `image.blood` runs on the derive as an external package: six operations, structs, optional arguments, byte buffers, declared failures, and generated types. Covers `bool`, `str`, `f64`, `u8`, `u32`, `i32`, `Vec`, and `Option`.
2. **Sync exports.** Enums, 64-bit integers, the remaining integer widths, `bloodpact.Value`, and the `new` template. Port `pkg/core`, then `image.blood`.
3. **Async.** `@bloodpact.async` on an operation returns a `Promise` and runs on the libuv pool with any `Data` input and output, replacing the `i64`-only path.
4. **Shared services.** Let one service run natively in Node, in Wasm, or on a server. Depends on the design of Blood's JS backend.

## Acceptance for phase 2

* `pkg/core` has no hand-written IDs, and its existing Node tests pass.
* A `tsc --noEmit` fixture accepts correct calls and rejects wrong ones.
* Round-trip tests cover every row of the mapping, including limits on each side of 2^53, `i64`, and `u64`.
* Tests cover a wrong argument type, a missing argument, and a declared failure.
* An unsupported type fails `blood check` with a message naming the parameter.

## Constraints for phase 2

* Tested on Blood 0.0.26 only. `std.meta` can change between releases, so pin a minimum version.
* Consumers need only the existing `allow_ffi: true` on the bloodpact dependency.
* The compiler's error for an unsupported type names the type but not the parameter. The derive has to check types itself to meet the acceptance test.
* `napi_is_buffer` also accepts `Float64Array` and `DataView`. `Vec<u8>` needs a check for `Uint8Array` specifically.
* Interfaces use a struct's short name, so two structs with the same short name need a build error.
* Every value passes through `Js`, which adds a copy for large buffers. Measure it before porting performance-sensitive addons.

## Open questions

1. **`bigint` for 64-bit integers?** Recommended: it is exact. The cost is that callers write `2n`, so authors should use `u32` or `f64` where they fit.
2. **Match the JS backend's shapes?** Recommended: use its `$` enum tag and `BloodError` fields so callers can switch targets. Its format is unreleased and may change.
