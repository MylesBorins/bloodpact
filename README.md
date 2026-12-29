# bloodpact

Node-API (N-API) bindings and CLI for writing native Node.js extensions in [Blood](https://github.com/anomalyco/blood).

Write extensions using Blood's effect system (`needs { bloodpact.Js }`) and error handling (`fails { bloodpact.Error }`), then compile directly to `.node` binaries with no C++ or `node-gyp`.

> Pre-alpha: Blood itself is pre-1.0 (`v0.0.26`). `bloodpact` currently targets macOS (Apple Silicon) and Linux with Node.js >= 22 (native ESM `.node` imports verified on Node 24.19+ and 26.5+).

## What it does

- Models the active JavaScript runtime as a Blood `service` (`bloodpact.Js`) with a live Node-API `layer` (`bloodpact.Js.Live`). Extension handlers declare `needs { bloodpact.Js } fails { bloodpact.Error }` with no context parameter threading, raw FFI types, or `std.Unsafe`.
- Compiles Blood packages to static libraries and links `.node` addons directly with the system C linker (`cc -shared`).
- Targets Node-API v8, so compiled addons work across Node.js versions, Bun, and Deno.
- Supports `i64`, `f64`, `bool`, UTF-8 `str`, `Object`, `Array`, `Buffer`, `Error`/`TypeError` throws, owned Blood structs via `std.hot` + `External` handles, and libuv worker-thread `Promise`s.
- Includes a CLI (`bloodpact new`, `build`, `check`, `test`, `clean`) that handles building, linking, and generating `index.mjs` and `index.d.ts` wrappers.

## Quickstart

### Prerequisites
- [Blood](https://blood-lang.org) (`curl -fsSL https://blood-lang.org/install.sh | sh`)
- Clang 16+ (`cc`)
- Node.js >= 22 (Node >= 24.19 / 26.5 for native `import addon from "./foo.node"`)

### Create, build, and test an addon

```bash
npx bloodpact new my-addon
cd my-addon
npx bloodpact build --esm
npx bloodpact test
```

## Example (`lib.blood`)

```blood
namespace my_addon

priv fn greet() -> bloodpact.Value needs { bloodpact.Js } fails { bloodpact.Error } {
    let name = bloodpact.Js.arg_str(0)?
    bloodpact.Js.string("Hello from Blood, $name!")?
}

priv fn add() -> bloodpact.Value needs { bloodpact.Js } fails { bloodpact.Error } {
    let a = bloodpact.Js.arg_i64(0)?
    let b = bloodpact.Js.arg_i64(1)?
    bloodpact.Js.int64(a + b)?
}

@c_fn("bloodpact_dispatch")
pub fn dispatch(env: u64, info: u64) -> u64 {
    provide { bloodpact.sys.Napi, bloodpact.Js.Live(env, info) } {
        bloodpact.finish(env, try {
            match bloodpact.dispatch_id(env, info)? {
                0 => greet()?
                1 => add()?
                id => fail bloodpact.Error.message("Unknown export id: $id")
            }
        })
    }
}

@export("napi_register_module_v1")
pub fn napi_register_module_v1(env: u64, exports: u64) -> u64 {
    provide { bloodpact.sys.Napi } {
        bloodpact.init(env, exports) { m =>
            try {
                m.export_fn("greet", 0)?
                m.export_fn("add", 1)?
            }
        }
    }
}
```

## Using it from Node.js

`bloodpact build --esm` emits `index.mjs` and `index.d.ts` with named exports:

```js
import { greet, add } from "./index.mjs";

console.log(greet("Node")); // "Hello from Blood, Node!"
console.log(add(20, 22));   // 42
```

Or import the `.node` file directly on Node 24.19+ / 26.5+:

```js
import addon from "./my_addon.node";
console.log(addon.greet("Node"));
```

## CLI

| Command | Description |
|---|---|
| `bloodpact new <dir> [--name PKG] [--local PATH]` | Scaffold a standalone Blood + Node addon project |
| `bloodpact build [--dev \| --release] [--pkg NAME] [--out PATH] [--target-name] [--esm]` | Compile a Blood package into a `.node` addon (and optional `index.mjs` / `index.d.ts`) |
| `bloodpact prepublish [--artifacts DIR]` | Generate `npm/<triple>/package.json`, copy built `.node` binaries, and sync `optionalDependencies` |
| `bloodpact bootstrap-npm [--dry-run]` | Publish initial `0.0.0-bootstrap` placeholder packages so npm OIDC Trusted Publishing can be configured |
| `bloodpact init-ci [--ci-only]` | Generate `.github/workflows/ci.yml` and `release.yml` for 3-platform CI and OIDC publishing |
| `bloodpact check` | Run `blood check` |
| `bloodpact test` | Run pure Blood unit tests (`blood test --engine vm`) and Node tests (`node --test`) |
| `bloodpact clean` | Remove `.bloodpact/` build artifacts |

## Prebuilt distribution (`optionalDependencies`)

To ship prebuilt `.node` binaries so end users do not need Blood or Clang installed:

1. Run `npx bloodpact init-ci` to generate 3-platform GitHub Actions workflows (`darwin-arm64`, `linux-x64-gnu`, `linux-arm64-gnu`).
2. Configure optional settings in `package.json`:
   ```json
   "bloodpact": {
     "binaryName": "my_addon",
     "packagePrefix": "@scope/my-addon",
     "targets": ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"]
   }
   ```
3. Run `npx bloodpact bootstrap-npm` once to publish `0.0.0-bootstrap` placeholders for the root and platform packages, then enable OIDC Trusted Publishing (`release.yml`) at the printed npm URLs.
4. Build with `npx bloodpact build --release --target-name --esm` to emit `<binaryName>.<triple>.node` and a platform-aware `index.mjs` loader (tries local builds first, then falls back to `optionalDependencies`).
5. Cut releases with `npm version patch && git push && git push --tags`. The release workflow builds on all three platforms, runs `npx bloodpact prepublish --artifacts artifacts`, and publishes the platform packages and root package via npm OIDC Trusted Publishing.

## Owned state and async Promises

- **Owned Blood structs (`std.hot` + `External`):** Box any `std.Storable` struct with `std.hot.box_new`, wrap the handle with `bloodpact.Js.external(handle)?`, mutate it with `std.hot.try_with_box_mut`, and free it with `std.hot.try_box_drop`.
- **Async work (`Promise`):** Call `bloodpact.Js.spawn_async_i64(label, op_id, input)?` to run pure Blood computation on Node's libuv worker threadpool and resolve a JS `Promise` back on the event loop.

See [pkg/core/lib.blood](pkg/core/lib.blood) and [test/bloodpact.test.mjs](test/bloodpact.test.mjs) for full examples.

## Repo layout

- `pkg/bloodpact`: Blood library (`sys.blood` raw N-API C ABI bindings, `js.blood` `service Js` and `layer Js.Live`, `types.blood`, `lib.blood`, and a small C pointer helper in `c/trampoline.c`).
- `pkg/core`: Blood addon used internally by the CLI to parse `package.blood` manifests, scan `export_fn` calls, and generate `index.mjs` / `index.d.ts`.
- `bin/bloodpact.mjs`: Zero-dependency Node CLI that bootstraps `.bloodpact/core.node` on first run and drives builds and tests.

## License

Apache-2.0. See [LICENSE](LICENSE).
