# AGENTS.md

Orientation, invariants, and workflow rules for contributors and AI agents working on `bloodpact`.

## Overview

`bloodpact` is a Node-API (N-API v8) bindings library and CLI for writing native `.node` extensions in [Blood](https://github.com/anomalyco/blood) without C++ or `node-gyp`.

### Workspace layout

- `workspace.blood`: Root Blood workspace with two members:
  - `pkg/bloodpact`: Reusable Blood library (`sys.blood` raw N-API C ABI bindings, `types.blood` `Value`/`Kind`/`Error`, `node.blood` `pub service Node` + `layer Live`, `export.blood` `@derive(bloodpact.Export)` and `@derive(bloodpact.Async)`, `data.blood` `Js`, `Shape` and the helpers derived code calls, `convert.blood` argument checks and errors, `ts.blood` `.d.mts` output, `async.blood` jobs, options and abort state, `lib.blood` routing and registration, `c/trampoline.c` crash guard, async work queue, and pointer and memcpy helpers).
  - `pkg/core`: Self-hosted Blood addon powering the CLI (`manifest.blood` manifest parser, ESM generator; `distribute.blood` platform-aware loader, per-target `package.json`, and CI/Release workflow generators).
- `bin/bloodpact.mjs`: Thin zero-dependency Node ESM bootstrapper (`new`, `build`, `init-ci`, `bootstrap-npm`, `prepublish`, `check`, `test`, `clean`). Knows the build primitive (generated entry file, `blood build --emit staticlib`, platform `cc -shared` linking), bootstraps `.bloodpact/core.node` on first run, and delegates CLI logic to `pkg/core`.
- `skills/bloodpact`: Bundled Agent Skill (`SKILL.md` + `references/api.md`) shipped in the npm package and installable via `npx skills add MylesBorins/bloodpact`.
- `test`: Node tests, one file per topic so that they run in parallel: `core`, `exports`, `refusals` (declarations the build rejects), `addons` (several files or packages), `docs` and `cli`.
- `fixtures`: `types.blood`, an addon that uses every kind of type, and `types.mts`, TypeScript that its declarations must accept or reject. `addon.mjs` has the helpers that build temporary addons.
- `docs/specs`: Design documents.

## Invariants

1. **A derive is the whole interface.** Authors export plain functions and write no entry points, registration or type annotations. Functions that call Node declare `needs { bloodpact.Node } fails { bloodpact.Error }`. Never leak `bloodpact.sys.Napi` or `std.Unsafe` into user code.
2. **The CLI generates the entry points.** Blood forbids fetched packages from calling `provide` on an `extern service` inside a `@c_fn`, and derives cannot emit `@c_fn`. `writeEntry` in `bin/bloodpact.mjs` lists derived functions with `blood map`, writes `bloodpact_entry.blood` into the addon's package, and removes it after the build. Blood ignores dot directories, so the file cannot live in `.bloodpact/`.
3. **Compile C sources with `-fPIC`.** `pkg/bloodpact/package.blood` must keep `c_flags: ["-fPIC"]` so `trampoline.c` links cleanly into shared `.node` libraries on Linux x64 and arm64.
4. **Nullable C callbacks must use `Option<std.ffi.CFn<...>>`.** Passing `CFn.null()` to a non-`Option` FFI parameter traps on entry in Blood.
5. **Single implementation for CLI logic.** Keep manifest parsing and loader and workflow generation in `pkg/core`. Entry generation is in JavaScript because `pkg/core` needs it to build.
6. **Pure Blood unit tests run on the VM engine.** Native `blood test` fails to link because `_napi_*` symbols are resolved dynamically from the `node` host binary. `bloodpact test` runs `blood test --engine vm`, followed by `node --test`.
7. **`std.hot` payloads must be `Storable` (no stored closures).** Async jobs store the export's position and `Js` values, and use `try_box_new_shared`, which needs `std.Portable + std.Storable`.
8. **`bootstrap-npm` checks ownership and publishes root first.** Never publish platform packages before confirming the root package is free or owned by the current npm user. Never commit `optionalDependencies` stamped by `prepublish`.
9. **Conversion is structural.** Blood refuses trait impls for another package's types, so `export.blood` writes conversions inline from each type's fields. They go through `bloodpact.Js`, and only `convert.blood` calls Node. Argument checks and TypeScript output both come from `Shape`. `Leaf` is for types that are not taken apart.
10. **`bloodpact_dispatch` has four modes.** `c/trampoline.c` calls it with a null `env` to run an async job on a worker thread, with a null `info` to settle its promise, and with `bloodpact.ABORT_INFO` from a JavaScript abort listener. `route` checks `ABORT_INFO` before the null `env` case. Node never passes a null `env` or `info`. Only `Js` and abort handles cross threads.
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

1. **Branch + PR flow:** Always work on a feature branch, push, open a PR, wait for CI to pass on `macos-15`, `ubuntu-24.04` and `ubuntu-24.04-arm` with Node 22, 24 and 26, and with the oldest supported Blood. Raise `MIN_BLOOD` and the version in `ci.yml` together, then merge. Do not push directly to `main`.
2. **Separate version bumps:** Keep feature and fix commits separate from version-bump commits. Releases are cut with `npm version <patch|minor|major>` (signed tags) and published automatically to npm via OIDC Trusted Publishing on `v*` tags.
3. **Docs style:** Keep `README.md`, `AGENTS.md`, and `skills/bloodpact/SKILL.md` plain, direct, and self-contained (no em-dashes, no unnecessary comparisons to other languages' binding frameworks). Keep `skills/bloodpact/` in sync when changing CLI flags or `bloodpact.Node` ops. Tests build the Blood examples in the docs and check that commands, options and ops are listed.

## License

Apache-2.0 (Copyright 2026 Myles Borins; see `LICENSE`).
