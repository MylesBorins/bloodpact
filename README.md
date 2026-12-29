# bloodpact

Node-API (N-API v8) bindings and CLI for writing native Node.js extensions in [Blood](https://github.com/anomalyco/blood).

Write extensions with Blood's effect system (`needs { bloodpact.Node }`) and error handling (`fails { bloodpact.Error }`), compile straight to `.node` binaries with no C++ or `node-gyp`, and publish prebuilt multi-platform packages to npm.

> Pre-alpha: Blood itself is pre-1.0 (`v0.0.26`). `bloodpact` supports macOS (`darwin-arm64`) and Linux (`linux-x64-gnu`, `linux-arm64-gnu`) with Node.js >= 22 (native ESM `.node` imports verified on Node 24.19+ and 26.5+).

## Live example

[`image.blood`](https://github.com/MylesBorins/image.blood) wraps Blood's native SIMD image library with `bloodpact` and ships prebuilt binaries for macOS arm64 and Linux x64/arm64 (no Blood toolchain needed to run):

```bash
npx image.blood bench
```

## Quickstart

### Prerequisites
- [Blood](https://blood-lang.org) (`curl -fsSL https://blood-lang.org/install.sh | sh`)
- Clang 16+ (`cc`)
- Node.js >= 22 (Node >= 24.19 / 26.5 for native `import addon from "./foo.node"`)

### Create, build, and test an addon

```bash
npx bloodpact new my-addon
cd my-addon
npm install
npx bloodpact build --esm
npx bloodpact test
```

## Writing an extension (`lib.blood`)

The active JS runtime is exposed as a Blood service (`bloodpact.Node`) backed by `bloodpact.Live`. Handlers declare `needs { bloodpact.Node } fails { bloodpact.Error }` with no context threading, raw FFI types, or `std.Unsafe`.

```blood
namespace my_addon

priv fn greet() -> bloodpact.Value needs { bloodpact.Node } fails { bloodpact.Error } {
    let name = bloodpact.Node.arg_str(0)?
    bloodpact.Node.string("Hello from Blood, $name!")?
}

priv fn add() -> bloodpact.Value needs { bloodpact.Node } fails { bloodpact.Error } {
    let a = bloodpact.Node.arg_i64(0)?
    let b = bloodpact.Node.arg_i64(1)?
    bloodpact.Node.int64(a + b)?
}

@c_fn("bloodpact_dispatch")
pub fn dispatch(env: u64, info: u64) -> u64 {
    provide { bloodpact.sys.Napi, bloodpact.Live(env, info) } {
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

### Importing from Node.js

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

## Supported JS interop

- Primitives and containers: `i64`, `f64`, `bool`, UTF-8 `str`, `Object`, `Array`, `Buffer`, `null`, `undefined`.
- Errors: `bloodpact.Error.message(...)` throws JS `Error`; `bloodpact.Error.type_error(...)` throws JS `TypeError`.
- Owned native structs: box any `std.Storable` struct with `std.hot.box_new`, hand it to JS via `bloodpact.Node.external(handle)?`, mutate with `std.hot.try_with_box_mut`, and free with `std.hot.try_box_drop`.
- Async work: call `bloodpact.Node.spawn_async_i64(label, op_id, input)?` to run pure Blood computation on Node's libuv worker threadpool and resolve a JS `Promise`.

See [skills/bloodpact/references/api.md](skills/bloodpact/references/api.md) and [pkg/core/lib.blood](pkg/core/lib.blood) for full examples.

## CLI

| Command | Description |
|---|---|
| `bloodpact new <dir> [--name PKG] [--local PATH]` | Scaffold a standalone Blood + Node addon project |
| `bloodpact build [--dev \| --release] [--pkg NAME] [--out PATH] [--target-name] [--esm]` | Compile a Blood package into a `.node` addon (and optional `index.mjs` / `index.d.ts`) |
| `bloodpact init-ci [--ci-only]` | Generate 3-platform `.github/workflows/ci.yml` and `release.yml` (npm OIDC Trusted Publishing) |
| `bloodpact bootstrap-npm [--dry-run]` | Check ownership and publish initial `0.0.0-bootstrap` packages so npm OIDC can be configured |
| `bloodpact prepublish [--artifacts DIR]` | Generate `npm/<triple>/package.json`, copy built `.node` binaries, and stamp `optionalDependencies` |
| `bloodpact check` | Run `blood check` |
| `bloodpact test` | Run pure Blood unit tests (`blood test --engine vm`) and Node tests (`node --test`) |
| `bloodpact clean` | Remove `.bloodpact/` build artifacts |

## Publishing prebuilt binaries

To ship prebuilt `.node` binaries via `optionalDependencies` so end users never need Blood or Clang installed:

1. Configure `package.json`:
   ```json
   "bloodpact": {
     "binaryName": "my_addon",
     "packagePrefix": "my-addon",
     "targets": ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"]
   }
   ```
2. Run `npx bloodpact init-ci` to generate `.github/workflows/ci.yml` and `release.yml`.
3. Run `npx bloodpact bootstrap-npm` once to publish `0.0.0-bootstrap` placeholders (root first, then platform packages), and enable npm Trusted Publishing (`release.yml`) at each printed URL.
4. Release with `npm version minor && git push && git push --tags`. CI builds and tests all three targets, runs `bloodpact prepublish` to stamp `optionalDependencies`, and publishes all platform packages and the root package via OIDC.

## Agent skill

`bloodpact` ships an [Agent Skill](https://agentskills.io) at [skills/bloodpact/SKILL.md](skills/bloodpact/SKILL.md):

```bash
npx skills add MylesBorins/bloodpact
```

Or sync it from `node_modules` in any project that depends on `bloodpact`:

```bash
npx skills sync
```

## Repo layout

- `pkg/bloodpact`: Blood library (`sys.blood` raw N-API C ABI bindings, `node.blood` `service Node` and `layer Live`, `types.blood`, `lib.blood`, and `c/trampoline.c`).
- `pkg/core`: Blood addon used by the CLI to parse `package.blood` manifests, scan `export_fn` calls, and generate loaders, `.d.ts` files, and CI workflows.
- `bin/bloodpact.mjs`: Zero-dependency Node CLI that bootstraps `.bloodpact/core.node` on first run and drives builds and tests.
- `skills/bloodpact`: Agent skill (`SKILL.md` + `references/api.md`).

## License

Apache-2.0. See [LICENSE](LICENSE).
