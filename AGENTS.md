# AGENTS.md

Orientation, invariants, and workflow rules for contributors and AI agents working on `bloodpact`.

## Overview

`bloodpact` is a Node-API (N-API v8) bindings library and CLI for writing native `.node` extensions in [Blood](https://github.com/anomalyco/blood) without C++ or `node-gyp`.

### Workspace layout

- `workspace.blood`: Root Blood workspace with two members:
  - `pkg/bloodpact`: Reusable Blood library (`sys.blood` raw N-API C ABI bindings, `types.blood` `Value`/`Kind`/`Error`, `node.blood` `pub service Node` + `layer Live`, `data.blood` `@derive(bloodpact.Data)` and `Js`/`Shape`, `api.blood` `@derive(bloodpact.Api)`, argument checks and `.d.ts` output, `async.blood` `@bloodpact.async` jobs, `lib.blood` module/dispatch/async helpers, `c/trampoline.c` crash guard, async work queue, and pointer and memcpy helpers).
  - `pkg/core`: Self-hosted Blood addon powering the CLI (`manifest.blood` manifest parser, export scanner, ESM/`.d.ts` generator; `distribute.blood` platform-aware loader, per-target `package.json`, and CI/Release workflow generators; `lib.blood` N-API exports and integration test handlers).
- `bin/bloodpact.mjs`: Thin zero-dependency Node ESM bootstrapper (`new`, `build`, `init-ci`, `bootstrap-npm`, `prepublish`, `check`, `test`, `clean`). Knows only the single build primitive (`blood build --emit staticlib` + platform `cc -shared` linking), bootstraps `.bloodpact/core.node` on first run, and delegates CLI logic to `pkg/core`.
- `skills/bloodpact`: Bundled Agent Skill (`SKILL.md` + `references/api.md`) shipped in the npm package and installable via `npx skills add MylesBorins/bloodpact`.
- `test/bloodpact.test.mjs`: Node integration tests and end-to-end CLI tests (`new`, `build --target-name --esm`, `prepublish`, `bootstrap-npm --dry-run`, `init-ci`).
- `fixtures`: `types.mts`, TypeScript that the generated declarations must accept or reject, and `manual.blood`, an addon that registers exports by hand.
- `docs/specs`: Design documents.

## Invariants

1. **Idiomatic Blood capability API.** Exports are services deriving `bloodpact.Api`. Functions that call Node declare `needs { bloodpact.Node } fails { bloodpact.Error }`. Never thread a manual context handle through user functions and never leak `bloodpact.sys.Napi` or `std.Unsafe` into user code.
2. **No `provide` inside `@c_fn` in `pkg/bloodpact`.** Blood forbids fetched external packages from calling `provide` on an `extern service` inside a `@c_fn`. Keep `@c_fn` entry points (`bloodpact_dispatch`, and for hand-registered async work `bloodpact_async_i64_exec`, `bloodpact_async_i64_complete`) in the root consumer package, with `__attribute__((weak))` defaults in `pkg/bloodpact/c/trampoline.c` for optional callbacks.
3. **Compile C sources with `-fPIC`.** `pkg/bloodpact/package.blood` must keep `c_flags: ["-fPIC"]` so `trampoline.c` links cleanly into shared `.node` libraries on Linux x64 and arm64.
4. **Nullable C callbacks must use `Option<std.ffi.CFn<...>>`.** Passing `CFn.null()` to a non-`Option` FFI parameter traps on entry in Blood.
5. **Single implementation for CLI logic.** Do not duplicate manifest parsing, export scanning, or codegen in JavaScript; keep that logic in `pkg/core` and keep `bin/bloodpact.mjs` a thin bootstrapper.
6. **Pure Blood unit tests run on the VM engine.** Native `blood test` fails to link because `_napi_*` symbols are resolved dynamically from the `node` host binary. `bloodpact test` runs `blood test --engine vm`, followed by `node --test`.
7. **`std.hot` payloads must be `Storable` (no stored closures).** Use integer `op_id` static dispatch for callbacks and libuv async jobs (`std.Portable + std.Storable` for `box_new_shared`).
8. **`bootstrap-npm` checks ownership and publishes root first.** Never publish platform packages before confirming the root package is free or owned by the current npm user. Never commit `optionalDependencies` stamped by `prepublish`.
9. **`Data` stays pure.** Blood traits cannot declare `needs`, so `Data` converts to and from `bloodpact.Js` and `api.blood` makes the Node calls. Argument checks and TypeScript output both come from `Shape`.
10. **`bloodpact_dispatch` has three modes.** `c/trampoline.c` calls it with a null `env` to run an async job on a worker thread and with a null `info` to settle its promise. Node never passes either as null. Only `Js` crosses threads.
11. **Traps become JS errors in C.** A Blood trap makes `bloodpact_dispatch` return 0, so `c/trampoline.c` checks `blood_last_trap_code()` after every call.
12. **Generated ESM locals start with `$`.** Blood names cannot contain `$`, so exports never collide with loader code.
13. **Linux addons link with `-z nodelete`.** Blood's thread-exit destructor lives in the addon, and Node can unload the addon when a Worker ends while threads that ran Blood code are still alive.

## Development and verification

```bash
blood check    # typecheck Blood workspace
blood lint     # must report 0 lint findings
npm ci         # TypeScript, used by the declaration tests
npm test       # blood test --engine vm + bootstrap core.node + node --test
npm pack --dry-run
```

For Blood language/stdlib reference, run `blood guide`, `blood guide std`, `blood guide ffi`, or `blood guide effects`.

## Git, PR, and release workflow

1. **Branch + PR flow:** Always work on a feature branch, push, open a PR, wait for 3-platform CI (`macos-15`, `ubuntu-24.04`, `ubuntu-24.04-arm`) to pass, then merge. Do not push directly to `main`.
2. **Separate version bumps:** Keep feature and fix commits separate from version-bump commits. Releases are cut with `npm version <patch|minor|major>` (signed tags) and published automatically to npm via OIDC Trusted Publishing on `v*` tags.
3. **Docs style:** Keep `README.md`, `AGENTS.md`, and `skills/bloodpact/SKILL.md` plain, direct, and self-contained (no em-dashes, no unnecessary comparisons to other languages' binding frameworks). Keep `skills/bloodpact/` in sync when changing CLI flags or `bloodpact.Node` ops. Tests build the Blood examples in the docs and check that commands, options and ops are listed.

## License

Apache-2.0 (Copyright 2026 Myles Borins; see `LICENSE`).
