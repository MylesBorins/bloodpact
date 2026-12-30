# bloodpact

Node-API (N-API v8) bindings and CLI for writing native Node.js extensions in [Blood](https://github.com/anomalyco/blood).

Declare exports as a Blood service, get argument checks and TypeScript types generated for you, compile straight to `.node` binaries with no C++ or `node-gyp`, and publish prebuilt multi-platform packages to npm.

> Pre-alpha: Blood itself is pre-1.0 (`v0.0.26`). `bloodpact` supports macOS (`darwin-arm64`) and Linux (`linux-x64-gnu`, `linux-arm64-gnu`) with Node.js >= 22.

## Live example

[`image.blood`](https://github.com/MylesBorins/image.blood) wraps Blood's native SIMD image library with `bloodpact` and ships prebuilt binaries for macOS arm64 and Linux x64/arm64 (no Blood toolchain needed to run):

```bash
npx image.blood bench
```

## Quickstart

### Prerequisites
- [Blood](https://blood-lang.org) 0.0.26 or newer (`curl -fsSL https://blood-lang.org/install.sh | sh`)
- Clang 16+ (`cc`)
- Node.js >= 22

### Create, build, and test an addon

```bash
npx bloodpact new my-addon
cd my-addon
npm install
npx bloodpact build --esm
npx bloodpact test
```

The first build runs `blood pkg lock` to create `package.lock`. Commit it.

## Writing an extension (`lib.blood`)

Declare the addon as a Blood service. `@derive(bloodpact.Api)` generates the argument checks, dispatch, registration and TypeScript declarations.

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

The two entry points at the end never change. To add an export, add a function to the service and its layer. Names become `camelCase` in JavaScript.

### Importing from Node.js

`bloodpact build --esm` emits `index.mjs` and a typed `index.d.ts` with named exports:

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

## Types and errors

| Blood | TypeScript | Notes |
|---|---|---|
| `bool`, `str` | `boolean`, `string` | |
| `f32`, `f64` | `number` | |
| Integers up to 32 bits | `number` | Fractions and out-of-range values throw `TypeError` |
| `i64`, `u64` | `bigint` | Out-of-range values throw `TypeError` |
| `Vec<u8>` | `Uint8Array` | Copied; results are Node `Buffer`s |
| `Vec<T>` | `T[]` | |
| `Option<T>` | `T \| undefined` | `null` is accepted; absent fields are omitted |
| Struct deriving `bloodpact.Data` | `interface` | |
| Enum deriving `bloodpact.Data` | Union tagged with `$` | Variants without fields are strings; positional fields are `_0`, `_1` |
| `()` | `void` | |
| `bloodpact.Value` | `unknown` | Passed through unread |

Maps, tuples, recursive types and nested `Option`s cannot cross to JavaScript. The build stops and names the argument or field to change.

Bad arguments throw a `TypeError` that names the argument, such as `width: expected number, got string`.

List expected failures in `fails`. A failure is a struct or enum deriving `bloodpact.Data`, thrown as an `Error` with `name: "BloodError"`, a `type` and a `value`:

```blood
@derive(bloodpact.Data)
pub struct NotFound { message: str, id: u32 }

@derive(bloodpact.Api)
pub service Users {
    fn name_of(id: u32) -> str fails { NotFound }
}
```

```js
try {
  nameOf(7);
} catch (err) {
  if (err.type === "my_addon.NotFound") console.log(err.message, err.value.id);
}
```

`index.d.ts` exports a matching `BloodError<Type, Value>` type. `fails { bloodpact.Error }` throws a plain `Error` or `TypeError` instead.

If Blood code crashes, for example on integer overflow, the call throws an `Error` with `code: "ERR_BLOOD_TRAP"` and the source location.

## Async functions

Mark a function with `@bloodpact.async` to run it on libuv's thread pool and return a `Promise`:

```blood
@derive(bloodpact.Api)
pub service Hashes {
    @bloodpact.async fn digest(input: Vec<u8>) -> Vec<u8>
}
```

```ts
export declare function digest(input: Uint8Array): Promise<Uint8Array>;
```

The layer function is ordinary Blood code. Arguments are copied before the call returns, and bad arguments, declared failures and crashes reject the promise. Async functions run off the JavaScript thread, so they cannot take or return `bloodpact.Value` or call `bloodpact.Node`.

## Working with Node directly

For owned native structs or promises you resolve yourself, take and return `bloodpact.Value` and call the `bloodpact.Node` service. Give the layer `needs { bloodpact.Node }`, and add `bloodpact.Live(env, info)` to `provide` in `dispatch`. You can also register exports by hand with `m.export_fn`.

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

- `pkg/bloodpact`: Blood library (`sys.blood` raw N-API C ABI bindings, `api.blood`, `async.blood` and `data.blood` derives and runtime, `node.blood` `service Node` and `layer Live`, `types.blood`, `lib.blood`, and `c/trampoline.c`).
- `pkg/core`: Blood addon used by the CLI to parse `package.blood` manifests, scan `export_fn` calls, and generate loaders, `.d.ts` files, and CI workflows.
- `bin/bloodpact.mjs`: Zero-dependency Node CLI that bootstraps `.bloodpact/core.node` on first run and drives builds and tests.
- `skills/bloodpact`: Agent skill (`SKILL.md` + `references/api.md`).

## Acknowledgements

Typed exports build on ideas from [Jaap Frolich](https://x.com/JaapFrolich)'s [JavaScript backend for Blood](https://blood.submodule.nl/) ([announcement](https://x.com/JaapFrolich/status/2137952709751779654)): TypeScript declarations generated from Blood signatures, enums tagged with `$`, and failures thrown as a `BloodError` with a `type` and `value`. The implementation here is separate and shares no code with it.

## License

Apache-2.0. See [LICENSE](LICENSE).
