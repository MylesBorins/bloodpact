# Spec: native objects

Status: draft, 2026-12-30

## Summary

A Blood struct with a private field crosses to JavaScript as an object instead of being copied. JavaScript calls its methods, and Node frees it when nothing uses it.

## Problem

Every export copies its arguments and results. An addon that needs to keep something, such as a terminal's screen or an open database, has to store it by hand in `std.hot`, pass it around as `bloodpact.Value`, and export a function to free it. JavaScript that forgets to call that function leaks memory.

## Author experience

```blood
namespace terminal

/// A terminal without a window.
pub struct Terminal { priv vt: vt.Terminal }

@derive(bloodpact.Export)
pub fn Terminal.open(rows: u32, cols: u32) -> Terminal {
    Terminal { vt: vt.Terminal.new(rows.to_u64(), cols.to_u64()) }
}

/// Feeds a program's output to the terminal.
@derive(bloodpact.Export)
pub fn Terminal.write(mut t: Terminal, data: [u8]) { t.vt.feed(data) }

@derive(bloodpact.Export)
pub fn Terminal.row(t: Terminal, index: u32) -> str { t.vt.row_text(index.to_u64()) }
```

```js
const term = Terminal.open(40, 120);
term.write(output);
term.row(0);
```

```ts
/** A terminal without a window. */
export declare class Terminal {
  private constructor();
  static open(rows: number, cols: number): Terminal;
  /** Feeds a program's output to the terminal. */
  write(data: Uint8Array): void;
  row(index: number): string;
  [Symbol.dispose](): void;
}
```

## Design

* **Which types are objects.** A struct with a private field. Today that is a build error, so no working addon changes, and there is no new annotation to learn. Structs whose fields are all public are still copied.
* **Methods.** When `T` is an object, an exported `T.name` whose first parameter is `T` becomes a method. Any other exported `T.name` becomes a static method. A function outside `T` can also take or return a `T`.
* **Changing an object.** `mut t: Terminal` changes the object in place. `mut` stays a build error for every other type.
* **Storage.** Blood keeps the value in a `std.hot` box, and the JavaScript object holds its handle. A Node-API type tag marks each class, so passing the wrong kind of object throws a `TypeError`.
* **Freeing.** Node frees the box after garbage collection. `[Symbol.dispose]()` frees it at once, and using the object afterwards throws.
* **Memory size.** Node does not know how much memory a Blood value holds, so it can wait too long to free it. An object can define `pub fn Terminal.byte_size(t: Terminal) -> u64`, which bloodpact reports to Node when it creates the object.

## First package

`terminal.blood`, a headless terminal built on Blood's `vt` package. A terminal is all long-lived state, so it needs this feature. It is useful for testing command-line apps, recording sessions, and programs that drive other terminal programs.

A prototype that stored `vt.Terminal` by hand, compared with `@xterm/headless` on 8 MB of output in a 40x120 terminal:

| Output | Blood | `@xterm/headless` |
|---|---|---|
| Plain text | 1368 MB/s | 105 MB/s |
| Colors and styles | 407 MB/s | 64 MB/s |
| Unicode | 595 MB/s | 106 MB/s |

The final screen text matched in all three. Styles, resizing and full-screen apps were not compared.

Blood's `lua` package is a second candidate. Its `lua.Vm` also keeps its state in a box between calls.

## Evidence for freeing

A spike on Blood 0.0.28 and Node 22 kept a decoded 1000x1000 image in a box and freed it from a Node-API finalizer.

| Opening 600 images, 4 MB each | Peak memory |
|---|---|
| Size not reported to Node | 2459 MB |
| Size reported to Node | 134 MB |

The finalizer, in `c/trampoline.c`, entered the Blood thread and called a `@c_fn` in the addon that dropped the box:

```c
static void finalize(uint64_t env, uint64_t box, uint64_t size) {
    int64_t total;
    blood_thread_enter();
    bloodpact_drop(box); // std.hot.try_box_drop<T>(box)
    if (size) napi_adjust_external_memory(env, -(int64_t)size, &total);
}
```

Creating the object calls `napi_adjust_external_memory` with the positive size.

## To prove first

* The generated entry file can free each object type. The spike had one type and a hand-written function.
* `napi_define_class` and type tags work with one shared dispatch function.
* A crash inside a method leaves the object either usable or cleanly unusable.
* Objects are freed when a worker thread exits.

## Phases

1. **Objects.** Methods, `mut`, freeing, `byte_size` and TypeScript classes. `terminal.blood` is built alongside.
2. **Async methods.** These need boxes that can cross threads, and a rule for using an object while a job is using it. Until then, an async function that takes or returns an object is a build error.

## Limits

* Objects can be parameters or results, but not fields, list items or parts of other values.
* No inheritance, getters or JavaScript constructors.
* Generic structs cannot be objects.

## Open questions

* Should a missing `byte_size` be a build warning? Probably, since forgetting it is what made the spike use 2.4 GB.
* `byte_size` is read once, but a terminal grows as it scrolls. Should methods that take `mut` report the size again?
* Is a private field clear enough as the trigger, or should objects need `@derive(bloodpact.Object)`? The private field is the simpler of the two.
