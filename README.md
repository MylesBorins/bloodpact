# bloodpact

Node-API (N-API v8) bindings and CLI for writing native Node.js extensions in [Blood](https://github.com/anomalyco/blood).

Put `@derive(bloodpact.Export)` above a Blood function, get argument checks and TypeScript types generated for you, compile straight to `.node` binaries with no C++ or `node-gyp`, and publish prebuilt multi-platform packages to npm.

> Pre-alpha: Blood itself is pre-1.0. `bloodpact` supports macOS (`darwin-arm64`) and Linux (`linux-x64-gnu`, `linux-arm64-gnu`) with Node.js >= 22.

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
npx bloodpact build
npx bloodpact test
```

The first build runs `blood pkg lock` to create `package.lock`. Commit it.

## Writing an extension (`lib.blood`)

Export a function with `@derive(bloodpact.Export)`. That is all the binding code an addon needs.

```blood
namespace my_addon

/// Greets someone by name.
@derive(bloodpact.Export)
pub fn greet(name: str) -> str { "Hello from Blood, $name!" }

@derive(bloodpact.Export)
pub fn add(a: i32, b: i32) -> i32 { a + b }
```

Names become `camelCase` in JavaScript, and doc comments carry over to the TypeScript declarations.

### Importing from Node.js

`bloodpact build` emits `index.mjs` and a typed `index.d.mts` with named exports:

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
| `Vec<u8>`, `[u8]` | `Uint8Array` in, `Buffer` out | Copied |
| `Vec<T>`, `[T]` | `T[]` | Slices are for whole parameters |
| `[T; N]` | `T[]` | Results only |
| `(A, B)` | `[A, B]` | |
| `Option<T>` | `T \| undefined` | `null` is accepted; absent fields are omitted |
| Struct | `interface` | Callers can leave out fields that have defaults |
| Enum | Union | A variant without fields is a string, such as `"pixelLimit"`. One with fields is an object tagged with `$`; positional fields are `_0`, `_1` |
| `type Size = u32 where self > 0` | The base type | Values that break the rule throw `TypeError` |
| `()` | `void` | |
| `bloodpact.Value` | `unknown` | Passed through unread |

Structs and enums need no annotation, including those from other packages. Maps, recursive types, nested `Option`s and structs with private fields cannot cross to JavaScript. The build stops and names the argument or field to change.

Take a struct for options. Fields with defaults are optional in JavaScript, and when every field has one, so is the argument:

```blood
pub type Size = u32 where self > 0
pub enum Fit { Cover, Contain }
pub struct ThumbnailOptions { width: Size, fit: Fit = .Cover }

@derive(bloodpact.Export)
pub fn thumbnail_pixels(options: ThumbnailOptions) -> u32 { options.width * options.width }
```

```js
thumbnailPixels({ width: 200 });
thumbnailPixels({ width: 0 }); // TypeError: options.width: must satisfy `value > 0`
```

Bad arguments throw a `TypeError` that names the argument, such as `width: expected number, got string`.

List expected failures in `fails`. A struct or enum is thrown as an `Error` with `name: "BloodError"`, a `code`, the Blood `type` and the `value`:

```blood
pub enum UserError {
    /// No user has that ID.
    NotFound { id: u32 }
    Suspended
}

@derive(bloodpact.Export)
pub fn name_of(id: u32) -> str fails { UserError } { fail UserError.NotFound { id } }
```

```js
try {
  nameOf(7);
} catch (err) {
  if (err.code === "notFound") console.log(err.message, err.value.id);
  // No user has that ID. (id: 7) 7
}
```

The message is the failure's `message` field if it has one, or else its doc comment or name, followed by its fields. `index.d.mts` exports a matching `BloodError` type. `fails { bloodpact.Error }` throws a plain `Error` or `TypeError` instead.

If Blood code crashes, for example on integer overflow, the call throws an `Error` with `code: "ERR_BLOOD_TRAP"` and the source location.

## Async functions

Use `@derive(bloodpact.Async)` to run a function on libuv's thread pool and return a `Promise`:

```blood
@derive(bloodpact.Async)
pub fn read_text(path: str) -> str needs { std.sys.Fs } fails { std.sys.IoError, std.Malformed } {
    std.sys.Fs.read_text(path)?
}
```

```ts
export declare function readText(path: string, options?: { signal?: AbortSignal }): Promise<string>;
```

Arguments are copied before the call returns, and bad arguments, declared failures and crashes reject the promise. Async functions run off the JavaScript thread, so they cannot use `bloodpact.Value` or `bloodpact.Node`.

Every async export takes an optional trailing `options?: { signal?: AbortSignal }` argument. The options argument is always the next argument after the Blood parameters. In TypeScript it comes after a trailing optional Blood parameter, so `readText(path, options)` and `readText(path, undefined, options)` are both clear. Only an object is read as options. Any other value there is ignored, so `paths.map(readText)` works.

```js
const controller = new AbortController();
const pending = readText("large.txt", { signal: controller.signal });
controller.abort();
await pending; // rejects with signal.reason, an AbortError by default
```

If the signal is already aborted, the call never runs. If it is queued, `napi_cancel_async_work` removes it from the queue. If it is running, cancellation cancels the call's Blood cancel scope, so blocking waits such as `std.sys.Net.accept` return and `defer` blocks run. The promise rejects with the signal's reason. The abort listener is removed when the call settles. Async calls without an AbortSignal have no cancel scope or watcher overhead.

Cancellation is cooperative: a CPU loop that does not check cancellation keeps running until it returns. A CPU loop can stop itself. Declare `needs { std.tasks.Tasks }`, open a `scope`, and check its token.

```blood
pub fn is_prime(n: u32) -> bool {
    let d: u32 = 2
    while d <= n / d {
        if n % d == 0 { return false }
        d += 1
    }
    n > 1
}

@derive(bloodpact.Async)
pub fn count_primes(limit: u32) -> u32 needs { std.tasks.Tasks } {
    scope {
        let token = std.tasks.scope_token()
        let found: u32 = 0
        for n in 2..limit {
            if std.tasks.CancelToken.is_cancelled(token) { return found }
            if is_prime(n) { found += 1 }
        }
        found
    }
}
```

An Async call holds one of libuv's four thread pool threads until it returns. A Worker cannot terminate while an Async call is blocked in `accept`.

## Services

An exported function can declare `needs`. The build provides the host for `std.sys` services, and for any other service `S` it provides the layer in its `default` clause, or else `S.Live`. To choose another layer, leave `S` out of `needs` and use `provide` inside the function. Layers are created for each call.

```blood
pub service Config { fn home() -> Option<str> }

pub layer Config.Live: Config needs { std.sys.Env } {
    fn home() -> Option<str> { std.sys.Env.var("HOME") }
}

@derive(bloodpact.Export)
pub fn home() -> Option<str> needs { Config } { Config.home() }
```

To work with JavaScript values directly, take and return `bloodpact.Value` and declare `needs { bloodpact.Node }`. See [skills/bloodpact/references/api.md](skills/bloodpact/references/api.md).

## CLI

| Command | Description |
|---|---|
| `bloodpact new <dir> [--name PKG] [--local PATH]` | Scaffold a standalone Blood + Node addon project |
| `bloodpact build [--dev \| --release] [--pkg NAME] [--out PATH] [--target-name]` | Compile a Blood package into a `.node` addon with its `index.mjs` and `index.d.mts` |
| `bloodpact init-ci [--ci-only]` | Generate `.github/workflows/ci.yml` and `release.yml` (npm OIDC Trusted Publishing) for `bloodpact.targets` in `package.json`, or all three platforms, pinned to the installed Blood version |
| `bloodpact bootstrap-npm [--dry-run]` | Check ownership and publish initial `0.0.0-bootstrap` packages so npm OIDC can be configured |
| `bloodpact prepublish [--artifacts DIR]` | Generate `npm/<triple>/package.json`, copy built `.node` binaries, `index.mjs` and `index.d.mts`, and stamp `optionalDependencies` |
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
   Keep `index.mjs` and `index.d.mts` in `files`. Git ignores them, so npm can leave them out otherwise. If you change `targets`, run `npx bloodpact init-ci` again.
2. Run `npx bloodpact init-ci` to generate `.github/workflows/ci.yml` and `release.yml`. They install the Blood version you have now, because `package.lock` ties packages from Blood to it. To upgrade, install the new version, then run `blood pkg update` and `npx bloodpact init-ci` again. It also sets `repository` in `package.json` from the `origin` remote if it is missing, because npm checks it when publishing from GitHub.
3. Run `npx bloodpact bootstrap-npm` once to publish `0.0.0-bootstrap` placeholders (root first, then platform packages), and enable npm Trusted Publishing (`release.yml`) at each printed URL.
4. Release with `npm version minor && git push && git push --tags`. CI builds and tests every target, runs `bloodpact prepublish` to stamp `optionalDependencies`, and publishes all platform packages and the root package via OIDC.

## Upgrading

An addon gets the CLI from npm and the library from Git. Upgrade them together:

1. Run `npm install -D bloodpact@latest`.
2. Set the same version in the `tag` of the `bloodpact` dependency in `package.blood`.
3. Run `blood pkg update`.

`bloodpact build` stops if the two are from different release lines, such as 0.5 and 0.6.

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

- `pkg/bloodpact`: Blood library (`sys.blood` raw N-API C ABI bindings, `export.blood` the derives, `data.blood`, `convert.blood`, `ts.blood` and `async.blood` conversions, types and jobs, `node.blood` `service Node` and `layer Live`, `types.blood`, `lib.blood`, and `c/trampoline.c`).
- `pkg/core`: Blood addon used by the CLI to parse `package.blood` manifests and generate loaders and CI workflows.
- `bin/bloodpact.mjs`: Zero-dependency Node CLI that bootstraps `.bloodpact/core.node` on first run and drives builds and tests.
- `skills/bloodpact`: Agent skill (`SKILL.md` + `references/api.md`).

## Acknowledgements

Typed exports build on ideas from [Jaap Frolich](https://x.com/JaapFrolich)'s [JavaScript backend for Blood](https://blood.submodule.nl/) ([announcement](https://x.com/JaapFrolich/status/2137952709751779654)): TypeScript declarations generated from Blood signatures, enums tagged with `$`, and failures thrown as a `BloodError` with a `type` and `value`. The implementation here is separate and shares no code with it.

## License

Apache-2.0. See [LICENSE](LICENSE).
