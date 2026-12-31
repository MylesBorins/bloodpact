---
name: bloodpact
description: Build, test, and publish native Node.js (.node) addons written in the Blood programming language using bloodpact. Use when creating a Blood Node-API (N-API) extension, wrapping a Blood library for Node.js, editing package.blood with bloodpact, or setting up prebuilt optionalDependencies and npm OIDC publishing with bloodpact.
license: Apache-2.0
---

# bloodpact

Node-API (N-API v8) bindings and CLI for writing native `.node` extensions in Blood with zero C++ or `node-gyp`.

## Prerequisites

- Blood 0.0.26 or newer (`blood --version`; install via `curl -fsSL https://blood-lang.org/install.sh | sh`)
- Clang 16+ (`cc`)
- Node.js >= 22

## Workflow

### 1. Scaffold and install

```bash
npx bloodpact new my-addon
cd my-addon
npm install
```

Add any Blood dependencies (for example `Dep { name: "image", source: .Blood }`) to `package.blood` and lock them. `bloodpact build`, `check` and `test` create a missing `package.lock`; run this after every later dependency change:

```bash
blood pkg lock
```

### 2. Declare the exports

Put `@derive(bloodpact.Export)` above each `pub fn` to export. Nothing else is needed: do not write entry points, registration, or annotations on structs and enums.

```blood
namespace my_addon

/// Greets someone by name.
@derive(bloodpact.Export)
pub fn greet(name: str) -> str { "Hello from Blood, $name!" }

@derive(bloodpact.Export)
pub fn add(a: i32, b: i32) -> i32 { a + b }
```

- Use `@derive(bloodpact.Async)` instead for slow functions. They run on libuv's thread pool, return a `Promise`, and cannot use `bloodpact.Value` or `bloodpact.Node`.
- When wrapping a library, use its types directly in signatures. Declare your own only to give JavaScript better names or fewer fields.
- For options, take a struct and give fields defaults. JavaScript callers can omit those fields.
- Check arguments with refined types, such as `pub type Size = u32 where self > 0`, instead of code in the function.
- Enum variants are `camelCase` strings in JavaScript, such as `"pixelLimit"`. Variants with fields are objects tagged with `$`.
- Declare expected failures with `fails { MyError }`. JavaScript gets a `BloodError` with `code`, `type` and `value`. Doc comments on error structs and variants become error messages.
- Functions can declare `needs`. `std.sys` services get the host, and any other service `S` gets its `default` layer or else `S.Live`, created for each call. The layer cannot take parameters. To choose another, leave the service out of `needs` and use `provide` inside the function.
- A crash in Blood code, such as integer overflow, throws an `Error` with `code: "ERR_BLOOD_TRAP"`.
- Prefer `u32`, `i32` or `f64` for everyday numbers. `i64` and `u64` are `bigint` in JavaScript.
- Maps, recursive types, nested `Option`s and structs with private fields cannot cross. The build names the argument that needs changing.

For the type table, the `bloodpact.Node` op list, and owned native structs (`std.hot` + `External`), read [references/api.md](references/api.md).

### 3. Build and test

```bash
npx bloodpact check
blood lint
npx bloodpact build --target-name
npx bloodpact test
```

- Pure Blood unit tests run via `blood test --engine vm` (handled automatically by `bloodpact test`), because `_napi_*` symbols only exist inside the `node` process.
- `npx bloodpact clean` removes `.bloodpact/` build artifacts.
- `--target-name` outputs `<binaryName>.<triple>.node`, a platform-aware `index.mjs` loader, and `index.d.mts`.

### 4. Ship prebuilt binaries via `optionalDependencies` + OIDC

1. Configure `package.json`:
   ```json
   "bloodpact": {
     "binaryName": "my_addon",
     "packagePrefix": "my-addon",
     "targets": ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"]
   }
   ```
   Keep `index.mjs` and `index.d.mts` in `files`. Git ignores them, so npm can leave them out otherwise. If you change `targets`, run `npx bloodpact init-ci` again.
2. Generate GitHub Actions workflows (`ci.yml` and `release.yml`) for those targets:
   ```bash
   npx bloodpact init-ci
   ```
   The workflows pin the installed Blood version, because `package.lock` ties packages from Blood to it. To upgrade, install the new version, then run `blood pkg update` and `npx bloodpact init-ci` again. It also sets `repository` in `package.json` from the `origin` remote if it is missing, because npm checks it when publishing from GitHub.
3. Reserve the root and platform packages on npm once (checks ownership, publishes root first as `0.0.0-bootstrap --tag bootstrap`, prints OIDC access URLs):
   ```bash
   npx bloodpact bootstrap-npm
   ```
4. Enable npm Trusted Publishing (`release.yml`) at each printed URL.
5. Release by tagging:
   ```bash
   npm version minor && git push && git push --tags
   ```

## Pitfalls

- **Upgrade the CLI and library together.** Run `npm install -D bloodpact@latest`, set the same version in the `tag` of the `bloodpact` dependency in `package.blood`, then run `blood pkg update`. `bloodpact build` stops if the two are from different release lines.
- **Do not commit `optionalDependencies` stamped by `bloodpact prepublish`.** `prepublish` runs in the CI `publish` job right before `npm publish`; committing unpublished platform package versions breaks `npm ci`.
- **Use a distinct Blood package name if wrapping a first-party Blood library.** For example, when wrapping `image`, name the Blood package `image_blood` in `package.blood` (with `bloodpact.binaryName: "image_blood"`) to avoid colliding with the `image` namespace.
- **Do not commit `bloodpact_entry.blood`.** `bloodpact build` writes it next to `lib.blood` and removes it afterwards. Only a build that is killed outright can leave it behind; the next build replaces it.
- **`std.hot` payloads must be `Storable`.** Stored closures cannot be placed in `std.hot`; use integer IDs to choose what to run. `@derive(bloodpact.Async)` functions need none of this.
