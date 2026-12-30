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

Declare the addon as a service with `@derive(bloodpact.Api)`. Add an export by adding a function to the service and its layer. The two entry points never change.

```blood
namespace my_addon

@derive(bloodpact.Api)
pub service Addon {
    /// Greets someone by name.
    fn greet(name: str) -> str
    fn add(a: i32, b: i32) -> i32
}

pub layer Addon.Live: Addon {
    fn greet(name: str) -> str { "Hello from Blood, $name!" }
    fn add(a: i32, b: i32) -> i32 { a + b }
}

@c_fn("bloodpact_dispatch")
pub fn dispatch(env: u64, info: u64) -> u64 {
    provide { bloodpact.sys.Napi, Addon.Live } { Addon.Node.dispatch(env, info) }
}

@export("napi_register_module_v1")
pub fn napi_register_module_v1(env: u64, exports: u64) -> u64 {
    provide { bloodpact.sys.Napi } { Addon.Node.register(env, exports) }
}
```

- Structs and enums that cross to JavaScript need `@derive(bloodpact.Data)`.
- Declare expected failures as `fails { MyFailure }`, where `MyFailure` derives `bloodpact.Data`. JavaScript gets a `BloodError` with `type` and `value`.
- Mark slow functions `@bloodpact.async` to run them on libuv's thread pool and return a `Promise`. They cannot use `bloodpact.Value` or `bloodpact.Node`.
- A crash in Blood code, such as integer overflow, throws an `Error` with `code: "ERR_BLOOD_TRAP"`.
- Prefer `u32`, `i32` or `f64` for everyday numbers. `i64` and `u64` are `bigint` in JavaScript.
- Maps, tuples and recursive types cannot cross. The build names the argument that needs changing.

For the type table, the `bloodpact.Node` op list, and owned native structs (`std.hot` + `External`), read [references/api.md](references/api.md).

### 3. Build and test

```bash
npx bloodpact check
blood lint
npx bloodpact build --target-name --esm
npx bloodpact test
```

- Pure Blood unit tests run via `blood test --engine vm` (handled automatically by `bloodpact test`), because `_napi_*` symbols only exist inside the `node` process.
- `npx bloodpact clean` removes `.bloodpact/` build artifacts.
- `--target-name --esm` outputs `<binaryName>.<triple>.node`, a platform-aware `index.mjs` loader, and `index.d.ts`.

### 4. Ship prebuilt binaries via `optionalDependencies` + OIDC

1. Configure `package.json`:
   ```json
   "bloodpact": {
     "binaryName": "my_addon",
     "packagePrefix": "my-addon",
     "targets": ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"]
   }
   ```
2. Generate 3-platform GitHub Actions workflows (`ci.yml` and `release.yml`):
   ```bash
   npx bloodpact init-ci
   ```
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

- **Do not commit `optionalDependencies` stamped by `bloodpact prepublish`.** `prepublish` runs in the CI `publish` job right before `npm publish`; committing unpublished platform package versions breaks `npm ci`.
- **Use a distinct Blood package name if wrapping a first-party Blood library.** For example, when wrapping `image`, name the Blood package `image_blood` in `package.blood` (with `bloodpact.binaryName: "image_blood"`) to avoid colliding with the `image` namespace.
- **Avoid `@c_fn` with `provide` inside fetched packages.** Keep `@c_fn` entry points in the root consumer package.
- **`std.hot` payloads must be `Storable`.** Stored closures cannot be placed in `std.hot`; use integer IDs to choose what to run. `@bloodpact.async` functions need none of this.
