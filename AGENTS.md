# AGENTS.md

Orientation, invariants, and workflow rules for contributors and AI agents working on `bloodpact`.

## What bloodpact is

`bloodpact` is a Node-API (N-API v8) bindings library and CLI for writing native `.node` extensions in [Blood](https://github.com/anomalyco/blood) without C++ or `node-gyp`.

### Workspace layout

- `workspace.blood` — Root Blood workspace with two members:
  - `pkg/bloodpact` — Reusable Blood library (`sys.blood` raw N-API C ABI bindings, `types.blood` `Value`/`Kind`/`Error`, `js.blood` `pub service Js` + `layer Js.Live`, `lib.blood` module/dispatch/async helpers, `c/trampoline.c` pointer & memcpy helpers).
  - `pkg/core` — Self-hosted Blood addon powering the CLI (`manifest.blood` manifest parser, export scanner, ESM/`.d.ts` wrapper generator; `distribute.blood` platform-aware loader, per-target `package.json`, and CI/Release workflow generators; `lib.blood` N-API exports + integration test handlers).
- `bin/bloodpact.mjs` — Thin zero-dependency Node ESM bootstrapper (`new`, `build`, `prepublish`, `bootstrap-npm`, `init-ci`, `check`, `test`, `clean`). Knows only the single build primitive (`blood build --emit staticlib` + platform `cc -shared` linking), bootstraps `.bloodpact/core.node` on first run, and delegates all real CLI logic to `pkg/core`.
- `test/bloodpact.test.mjs` — Node integration tests + end-to-end `bloodpact new` scaffold/build/test verification.

## Invariants

1. **Idiomatic Blood capability API.** Extension handlers declare `needs { bloodpact.Js } fails { bloodpact.Error }`. Never thread a manual context handle through user functions and never leak `bloodpact.sys.Napi` or `std.Unsafe` into user code.
2. **No `provide` inside `@c_fn` in `pkg/bloodpact`.** Blood forbids fetched external packages from calling `provide` on an `extern service` inside a `@c_fn`. Keep `@c_fn` entry points (`bloodpact_dispatch`, `bloodpact_async_i64_exec`, `bloodpact_async_i64_complete`) in the root consumer package, with `__attribute__((weak))` defaults in `pkg/bloodpact/c/trampoline.c` for optional callbacks.
3. **Always compile C sources with `-fPIC`.** `pkg/bloodpact/package.blood` must keep `c_flags: ["-fPIC"]` so `trampoline.c` links cleanly into shared `.node` libraries on Linux x64 and arm64.
4. **Nullable C callbacks must use `Option<std.ffi.CFn<...>>`.** Passing `CFn.null()` to a non-`Option` FFI parameter traps on entry in Blood.
5. **Single implementation for CLI logic.** Do not duplicate manifest parsing, export scanning, or codegen in JavaScript; keep that logic in `pkg/core` and let `bin/bloodpact.mjs` remain a thin bootstrapper.
6. **Pure Blood unit tests run on the VM engine.** Native `blood test` fails to link because `_napi_*` symbols are resolved dynamically from the `node` host binary. `bloodpact test` runs `blood test --engine vm` for pure Blood unit tests, followed by `node --test` for native integration tests.
7. **`std.hot` payloads must be `Storable` (no stored closures).** Use integer `op_id` static dispatch for callbacks and libuv async jobs (`std.Portable + std.Storable` for `box_new_shared`).

## Development & Verification

```bash
blood check    # typecheck Blood workspace
blood lint     # must report 0 lint findings
npm test       # blood test --engine vm + bootstrap core.node + node --test (includes e2e `bloodpact new`)
npm pack --dry-run
```

For Blood language/stdlib reference, run `blood guide`, `blood guide std`, `blood guide ffi`, or `blood guide effects`.

## Git, PR & Release Workflow

1. **Branch + PR flow:** Always work on a feature branch, push, open a PR, wait for 3-platform CI (`macos-15`, `ubuntu-24.04`, `ubuntu-24.04-arm`) to pass, then merge. Do not push directly to `main`.
2. **Separate version bumps:** Keep feature and fix commits separate from version-bump commits. Releases are cut with `npm version <patch|minor|major>` (with signed tags) and published automatically to npm via OIDC Trusted Publishing on `v*` tags.
3. **README style:** Keep docs plain, direct, and self-contained (no em-dashes, no unnecessary comparisons to other languages' binding frameworks).

## License

Apache License 2.0 (Copyright 2026 Myles Borins; see `LICENSE`).
