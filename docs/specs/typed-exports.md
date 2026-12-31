# Spec: typed exports

Status: implemented, 2026-12-30

## Summary

`@derive(bloodpact.Export)` on a Blood function exports it to JavaScript. It generates argument checks, conversion, error mapping and TypeScript declarations. `bloodpact build` generates the entry points.

## Goals

* An addon contains no binding code besides the derive.
* A function can use another package's types without redeclaring them.
* JavaScript callers get names, defaults, types and errors that read like JavaScript.

## Prior art

Jaap Frolich's [JavaScript backend for Blood](https://blood.submodule.nl/) ([announcement](https://x.com/JaapFrolich/status/2137952709751779654)) generates TypeScript declarations from Blood signatures, tags enums with `$`, and throws failures as a `BloodError` with a `type` and `value`. This design adopts all three.

## Author experience

```blood
namespace my_addon

pub type Size = u32 where self > 0
pub struct ResizeOptions { width: Size, height: Size, filter: image.Filter = .Lanczos }

/// Resizes a PNG.
@derive(bloodpact.Export)
pub fn resize(input: [u8], options: ResizeOptions) -> Vec<u8> fails { image.Error } {
    let source = image.decode(input, image.Caps.default())?
    image.png_encode(image.resample(source, options.width, options.height, options.filter)?)?
}
```

```ts
export interface ResizeOptions { width: number; height: number; filter?: Filter }
export declare function resize(input: Uint8Array, options: ResizeOptions): Buffer;
```

## Design

### Conversion

Blood refuses trait impls for another package's types, so the derive reads the fields and variants of every type in the signature and writes the conversion inline. Values pass through `bloodpact.Js`, which holds them in Blood memory and can cross threads. Each type also has a `Shape`, which drives both the argument checks and the TypeScript output. The [API reference](../../skills/bloodpact/references/api.md) has the type mapping.

* A struct field with a default can be left out by callers. Results always have it, so a type used both ways becomes two interfaces.
* A refined type's rule is checked, and a value that breaks it throws a `TypeError`.
* Names convert to `camelCase`. Names that collide and JavaScript reserved words are build errors.

### Errors

Bad arguments throw a `TypeError` that names the argument. A declared failure throws an `Error` with `name: "BloodError"`, a `code` (the variant, or the struct's name), a `type` (the full Blood name) and a `value`. A crash throws an `Error` with `code: "ERR_BLOOD_TRAP"`.

### Async

`@derive(bloodpact.Async)` runs the function on libuv's pool and returns a `Promise`. Arguments are copied first. These functions cannot use `bloodpact.Value` or `bloodpact.Node`, which belong to the JavaScript thread.

### Entry points

A derive cannot emit `@c_fn` or `@export`, and a fetched package cannot provide an `extern service` inside a `@c_fn`. The CLI therefore lists the derived functions with `blood map`, writes the entry points into the addon's own package, and removes the file after the build. Each function gets the layers its `needs` call for: the host for `std.sys` services, and for any other service `S`, its `default` layer or else `S.Live`.

The addon carries its export names and declarations in a hidden `__bloodpact` property, which the CLI reads to write `index.mjs` and `index.d.mts`.

## Limits

* Needs Blood 0.0.26, which the CLI checks. `std.meta` can change between releases.
* Maps, recursive types, nested `Option`s and structs with private fields are build errors.
* The build picks one layer for each service, creates it for each call, and cannot give it parameters. A function can `provide` another layer itself.
* Garbage collection does not free native state.

## Decisions

* **64-bit integers are `bigint`.** It is exact. Callers write `2n`, so authors should use `u32` or `f64` where they fit.
* **Enums are tagged with `$`.** TypeScript narrows on it, and it cannot clash with a field because Blood names cannot contain `$`.
