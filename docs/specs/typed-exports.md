# Spec: typed exports with `@derive(bloodpact.Api)`

Status: implemented, 2026-12-30

## Summary

Declare an addon as a Blood `service`. `@derive(bloodpact.Api)` generates argument decoding, dispatch, registration, error mapping, and TypeScript declarations. Authors write normal Blood functions and JS callers get real types.

## Problem

With manual registration, each export takes three hand-written steps: read arguments by index, add a `match` arm, and register a name with the same numeric ID. Nothing checks that the ID and name agree. `index.d.ts` types those exports as `(...args: unknown[]) => unknown`, because the CLI finds exports by scanning source text for `export_fn("`.

## Prior art

* Jaap Frolich's [JavaScript backend for Blood](https://blood.submodule.nl/) ([announcement](https://x.com/JaapFrolich/status/2137952709751779654)) generates TypeScript declarations from Blood signatures, tags enums with `$`, and throws failures as a `BloodError` with a `type` and `value`. This design adopts all three.
* Blood's `http` package uses `@derive(http.Api)` to generate a router and client from a service. `bloodpact.Api` follows the same approach.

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
 * @throws {BloodError<"my_addon.BadImage", BadImage>}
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
| `f32`, `f64` | `number` | |
| Integers up to 32 bits | `number` | Reject fractions and out-of-range values |
| `i64`, `u64` | `bigint` | Reject out-of-range values |
| `Vec<u8>` | `Uint8Array` | Copied; returns a `Buffer` |
| `Vec<T>` | `T[]` | |
| `Option<T>` | `T \| undefined` | `null` also accepted as input |
| `()` | `void` | |
| `Data` struct | `interface` | Field names become `camelCase`; an absent `Option` is omitted |
| `Data` enum | Tagged union on `$` | Fieldless variants are strings; positional fields are `_0`, `_1` |
| `bloodpact.Value` | `unknown` | Escape hatch |

Operation and parameter names convert from `snake_case` to `camelCase`. Names that collide after conversion and JavaScript reserved words are build errors.

### Errors

Bad arguments throw `TypeError` naming the parameter, such as `width: expected number, got string`. A declared failure throws an `Error` with `name: "BloodError"`, `type` (the full Blood name), and `value` (the converted payload). A string `message` field becomes the error's message. A failure is a struct or enum that derives `Data`. `bloodpact.Error` throws a plain `Error` or `TypeError`. A crash in Blood code throws an `Error` with `code: "ERR_BLOOD_TRAP"`. Async operations reject with the same errors. The declarations export `BloodError<Type, Value>`.

### CLI

`register` also attaches a non-enumerable `__bloodpact` property holding the export names and declaration text. `bloodpact build --esm` loads the new binary, reads that property, and writes `index.mjs` and `index.d.ts`. Addons without the property use the current scanner.

### Compatibility

`export_fn` and `bloodpact.Node` stay supported. A package uses `Api` or manual dispatch, not both; `bloodpact.Value` covers operations the mapping cannot express.

## Phases

1. **Spike (done).** `image.blood` runs on the derive as an external package: six operations, structs, optional arguments, byte buffers, declared failures, and generated types. Covers `bool`, `str`, `f64`, `u8`, `u32`, `i32`, `Vec`, and `Option`.
2. **Sync exports (done).** The full mapping, build-time checks, and the `new` template. `pkg/core` and `image.blood` both use it.
3. **Async (done).** `@bloodpact.async` on an operation returns a `Promise` and runs on the libuv pool with any `Data` type except `bloodpact.Value`. It needs no extra entry points. `spawn_async_i64` stays for addons that register exports by hand.

## Acceptance for phase 2

* `pkg/core` has no hand-written IDs, and its existing Node tests pass.
* A `tsc --noEmit` fixture accepts correct calls and rejects wrong ones.
* Round-trip tests cover every row of the mapping, including limits on each side of 2^53, `i64`, and `u64`.
* Tests cover a wrong argument type, a missing argument, and a declared failure.
* An unsupported type fails `blood check` with a message naming the parameter.

## Limits

* Needs Blood 0.0.26, which the CLI checks. `std.meta` can change between releases.
* Consumers need only the existing `allow_ffi: true` on the bloodpact dependency.
* Maps, tuples, recursive types, refined types, and nested `Option`s are build errors.
* A struct or enum missing `@derive(bloodpact.Data)` is reported by the Blood compiler, which names the type but not the parameter.
* Two types with the same short name fail when the addon loads, which `bloodpact build --esm` does.

## Decisions

* **64-bit integers are `bigint`.** It is exact. Callers write `2n`, so authors should use `u32` or `f64` where they fit.
* **Enums are tagged with `$`.** TypeScript narrows on it, and it cannot clash with a field because Blood names cannot contain `$`.
