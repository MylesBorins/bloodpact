import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const core = createRequire(import.meta.url)("../.bloodpact/core.node");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("bloodpact self-hosted core addon", () => {
  it("returns a string from Blood", () => {
    assert.equal(core.ping(), "pong from bloodpact core!");
  });

  it("parses package.blood manifests into JS objects", () => {
    const manifestSrc = readFileSync(join(ROOT, "pkg", "core", "package.blood"), "utf8");
    const parsed = core.parseManifest(manifestSrc);
    assert.deepEqual(parsed, {
      name: "core",
      version: "0.1.0",
      hasFfi: true,
    });
  });

  it("scans export_fn registrations into JS string arrays", () => {
    const src = 'm.export_fn("ping", 0)?\n// m.export_fn("old", 1)?\nm.export_fn("parseManifest", 1)?\n';
    assert.deepEqual(core.scanExports(src), ["ping", "parseManifest"]);
  });

  it("generates ESM wrapper and TypeScript declarations", () => {
    const mjs = core.generateEsmWrapper("./core.node", ["ping", "parseManifest"]);
    assert.match(mjs, /createRequire\(import\.meta\.url\)\("\.\/core\.node"\)/);
    assert.match(mjs, /export \{ \$ping as ping, \$parseManifest as parseManifest \};/);
    assert.match(mjs, /export default addon;/);

    const dts = core.generateDts(["ping", "parseManifest"]);
    assert.match(dts, /export declare function ping\(/);
    assert.match(dts, /export declare function parseManifest\(/);
  });

  it("generates platform-aware loader, platform package.json, and CI/Release workflows", () => {
    const loader = core.generatePlatformLoader("demo", "@acme/demo", ["greet", "add"]);
    assert.match(loader, /darwin-arm64/);
    assert.match(loader, /@acme\/demo-\$\{triple\}/);
    assert.match(loader, /export \{ \$greet as greet, \$add as add \};/);

    const macPkg = JSON.parse(
      core.generatePlatformPkgJson("@acme/demo-darwin-arm64", "1.2.3", "demo.darwin-arm64.node", "darwin-arm64", "MIT", ""),
    );
    assert.deepEqual(macPkg.os, ["darwin"]);
    assert.deepEqual(macPkg.cpu, ["arm64"]);
    assert.equal(macPkg.libc, undefined);

    const linPkg = JSON.parse(
      core.generatePlatformPkgJson("@acme/demo-linux-x64-gnu", "1.2.3", "demo.linux-x64-gnu.node", "linux-x64-gnu", "MIT", ""),
    );
    assert.deepEqual(linPkg.os, ["linux"]);
    assert.deepEqual(linPkg.cpu, ["x64"]);
    assert.deepEqual(linPkg.libc, ["glibc"]);

    assert.match(core.generateCiYml(), /ubuntu-24\.04-arm/);
    assert.match(core.generateReleaseYml("demo"), /npx bloodpact prepublish --artifacts artifacts/);
  });
});

describe("bloodpact N-API type conversions & error handling", () => {
  it("handles i64 and f64 arithmetic", () => {
    assert.equal(core.addI64(20, 22), 42);
    assert.equal(core.addI64(-100, 42), -58);
    assert.equal(core.addF64(1.5, 2.25), 3.75);
  });

  it("handles booleans", () => {
    assert.equal(core.negateBool(true), false);
    assert.equal(core.negateBool(false), true);
  });

  it("round-trips UTF-8 strings including Unicode and empty strings", () => {
    const parsed = core.parseManifest('Package {\n  name: "héllo-🩸"\n  version: "1.0.0"\n}\n');
    assert.equal(parsed.name, "héllo-🩸");
    assert.deepEqual(core.scanExports(""), []);
  });

  it("round-trips Node Buffers cleanly", () => {
    const input = Buffer.from([1, 2, 3, 4, 255]);
    const reversed = core.reverseBuffer(input);
    assert.ok(Buffer.isBuffer(reversed));
    assert.deepEqual([...reversed], [255, 4, 3, 2, 1]);

    const empty = core.reverseBuffer(Buffer.alloc(0));
    assert.ok(Buffer.isBuffer(empty));
    assert.equal(empty.length, 0);
  });

  it("throws JS Error from Blood JsError.error", () => {
    assert.throws(() => core.failWithError("boom from blood"), {
      name: "Error",
      message: "boom from blood",
    });
  });

  it("throws JS TypeError on missing or wrong-typed arguments", () => {
    assert.throws(() => core.addI64(1), { name: "TypeError" });
    assert.throws(() => core.addI64("not a number", 2), { name: "TypeError" });
    assert.throws(() => core.negateBool(123), { name: "TypeError" });
    assert.throws(() => core.reverseBuffer("not a buffer"), { name: "TypeError" });
  });

  it("manages owned native Blood structs via External handles", () => {
    const counter = core.counterNew(10);
    assert.equal(core.counterAdd(counter, 5), 15);
    assert.equal(core.counterAdd(counter, 27), 42);
    assert.equal(core.counterDrop(counter), true);
    assert.equal(core.counterDrop(counter), false);
    assert.throws(() => core.counterAdd(counter, 1), {
      name: "Error",
      message: "Counter handle has been dropped",
    });
  });

  it("runs async Blood work on libuv threadpool and resolves a JS Promise", async () => {
    const [a, b] = await Promise.all([core.asyncSum(100), core.asyncSum(1000)]);
    assert.equal(a, 5050);
    assert.equal(b, 500500);
    await assert.rejects(core.asyncSum(-1), { message: "Async work crashed" });
  });
});

describe("typed exports", () => {
  const scalars = {
    byte: 255, short: 65535, word: 2 ** 32 - 1, tiny: -128, small: -32768, int: -(2 ** 31), single: 0.5,
    big: -(2n ** 63n), huge: 2n ** 64n - 1n,
  };

  it("round-trips every number type at its limits", () => {
    assert.deepEqual(core.echoScalars(scalars), scalars);
    for (const n of [2n ** 53n - 1n, 2n ** 53n + 1n, 2n ** 63n - 1n, -(2n ** 53n) - 1n]) {
      assert.equal(core.echoScalars({ ...scalars, big: n }).big, n);
    }
    assert.equal(core.echoScalars({ ...scalars, huge: 2n ** 53n + 1n }).huge, 2n ** 53n + 1n);
  });

  it("rejects numbers outside a type's range", () => {
    const bad = {
      byte: 256, short: -1, word: 2 ** 32, tiny: 128, small: 1.5, int: 2 ** 31, single: "1",
      big: 2n ** 63n, huge: -1n,
    };
    for (const [key, value] of Object.entries(bad)) {
      assert.throws(() => core.echoScalars({ ...scalars, [key]: value }), (err) => {
        assert.equal(err.name, "TypeError");
        assert.ok(err.message.startsWith(`value.${key}: `), err.message);
        return true;
      });
    }
    assert.throws(() => core.echoScalars({ ...scalars, big: 1 }), { message: "value.big: expected bigint, got number" });
  });

  it("round-trips enums as strings and tagged objects", () => {
    for (const shape of ["Dot", { $: "Circle", radius: 1.5 }, { $: "Pair", _0: 3, _1: "x" }, { $: "Pair", _0: 3 }]) {
      assert.deepEqual(core.echoShape(shape), shape);
    }
    for (const bad of ["Circle", { $: "Dot" }, { $: "Nope" }, {}, null, 1]) {
      assert.throws(() => core.echoShape(bad), {
        name: "TypeError",
        message: 'value: expected "Dot" or { $: "Circle" } or { $: "Pair" }',
      });
    }
    assert.throws(() => core.echoShape({ $: "Circle" }), { message: "value.radius: expected number, got undefined" });
  });

  it("round-trips nested arrays, bytes, optionals and passed-through values", () => {
    const anyValue = Symbol("same");
    const out = core.echoNested({
      shapes: ["Dot", { $: "Circle", radius: 2 }], grid: [[1, 2], []], blobs: [new Uint8Array([1, 2])],
      maybe: ["a", undefined, null], anyValue,
    });
    assert.deepEqual(out.shapes, ["Dot", { $: "Circle", radius: 2 }]);
    assert.deepEqual(out.grid, [[1, 2], []]);
    assert.deepEqual([...out.blobs[0]], [1, 2]);
    assert.deepEqual(out.maybe, ["a", undefined, undefined]);
    assert.equal(out.anyValue, anyValue);
    assert.throws(
      () => core.echoNested({ shapes: [], grid: [[1], [2, "x"]], blobs: [], maybe: [], anyValue }),
      { message: "value.grid[1][1]: expected number, got string" },
    );
  });

  it("accepts only Uint8Array as bytes", () => {
    assert.deepEqual([...core.reverseBuffer(new Uint8Array([1, 2, 3]).subarray(1))], [3, 2]);
    for (const bad of [new Float64Array(1), new Uint8ClampedArray(1), new DataView(new ArrayBuffer(8)), [1]]) {
      assert.throws(() => core.reverseBuffer(bad), { name: "TypeError" });
    }
  });

  it("throws declared failures as BloodError", () => {
    const caught = (kind) => {
      try {
        core.failWith(kind);
      } catch (err) {
        assert.ok(err instanceof Error);
        return { name: err.name, type: err.type, message: err.message, value: err.value };
      }
    };
    assert.deepEqual(caught("rejected"), {
      name: "BloodError", type: "core.Rejected", message: "not allowed", value: { message: "not allowed", code: 7 },
    });
    assert.deepEqual(caught("busy"), {
      name: "BloodError", type: "core.Broken", message: "core.Broken", value: { $: "Busy", retryAfter: 30 },
    });
    assert.equal(caught("other").value, "Offline");
  });

  it("throws when Blood code crashes, and keeps working", () => {
    assert.throws(() => core.addI32(2 ** 31 - 1, 1), (err) => {
      assert.equal(err.code, "ERR_BLOOD_TRAP");
      assert.match(err.message, /integer_overflow/);
      return true;
    });
    assert.equal(core.addI32(1, 2), 3);
  });

  it("keeps error messages that contain NUL", () => {
    assert.throws(() => core.failWithError("a\0b"), { name: "Error", message: "a\0b" });
  });

  it("passes on exceptions thrown while reading arguments", () => {
    const boom = new RangeError("from a getter");
    assert.throws(() => core.echoScalars({ get byte() { throw boom; } }), (err) => err === boom);
  });

  it("runs async operations off the JS thread with any data type", async () => {
    const pending = core.sumAsync([1, 2, 3], 10);
    assert.ok(pending instanceof Promise);
    assert.equal(await pending, 60);
    assert.equal(await core.sumAsync([]), 0);
    const bytes = new Uint8Array(100_000).fill(7);
    const shape = { $: "Pair", _0: 1, _1: "x" };
    const out = await core.echoAsync(scalars, shape, bytes);
    assert.deepEqual({ value: out.value, shape: out.shape }, { value: scalars, shape });
    assert.deepEqual(new Uint8Array(out.bytes), bytes);
    const many = await Promise.all(Array.from({ length: 500 }, (_, i) => core.sumAsync([i, 1])));
    assert.deepEqual(many, Array.from({ length: 500 }, (_, i) => i + 1));
  });

  it("keeps the event loop running during async operations", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await core.spinAsync(200);
    clearInterval(timer);
    assert.ok(ticks >= 5, `only ${ticks} ticks`);
  });

  it("copies async arguments before returning", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const pending = core.echoAsync(scalars, "Dot", bytes);
    bytes.fill(9);
    assert.deepEqual([...(await pending).bytes], [1, 2, 3]);
  });

  it("rejects async failures, bad arguments and crashes", async () => {
    await assert.rejects(core.failAsync("rejected"), {
      name: "BloodError", type: "core.Rejected", message: "not allowed", value: { message: "not allowed", code: 7 },
    });
    await assert.rejects(core.failAsync("busy"), { type: "core.Broken", value: { $: "Busy", retryAfter: 30 } });
    await assert.rejects(core.failAsync("type"), { name: "TypeError", message: "wrong kind" });
    await assert.rejects(core.failAsync("other"), { name: "Error", message: "a\0b" });
    await assert.rejects(core.sumAsync("x"), { name: "TypeError", message: "values: expected array, got string" });
    await assert.rejects(core.sumAsync([2 ** 32 - 1, 1]), { code: "ERR_BLOOD_TRAP", message: /integer_overflow/ });
    await assert.rejects(core.nodeAsync(), { message: "`bloodpact.Node` is not available in an async operation" });
    const boom = new RangeError("from a getter");
    await assert.rejects(core.echoAsync({ get byte() { throw boom; } }, "Dot", new Uint8Array()), (err) => err === boom);
    assert.equal(await core.sumAsync([1]), 1);
  });

  it("survives a worker thread that exits during async operations", async () => {
    const addon = JSON.stringify(join(ROOT, ".bloodpact", "core.node"));
    const source = `const core = require(${addon});
      for (let i = 0; i < 20; i++) core.spinAsync(20);
      core.sumAsync([1, 2]).then((n) => require("node:worker_threads").parentPort.postMessage(n));`;
    const script = `const { Worker } = require("node:worker_threads");
      const w = new Worker(${JSON.stringify(source)}, { eval: true });
      setTimeout(() => w.terminate().then(() => console.log("terminated")), 60);`;
    const res = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    assert.deepEqual({ status: res.status, signal: res.signal }, { status: 0, signal: null }, res.stderr);
    assert.match(res.stdout, /terminated/);
  });

  it("generates declarations that TypeScript checks", () => {
    const { dts, exports } = core.__bloodpact;
    assert.deepEqual(Object.keys(core), exports);
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-dts-"));
    try {
      writeFileSync(join(tmp, "index.d.mts"), dts);
      cpSync(join(ROOT, "fixtures", "types.mts"), join(tmp, "types.mts"));
      const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
      const args = [tsc, "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", "types.mts"];
      const res = spawnSync(process.execPath, args, { cwd: tmp, encoding: "utf8" });
      assert.equal(res.status, 0, res.stdout + res.stderr);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses unsupported declarations at build time and names where they are", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-refuse-"));
    const demoDir = join(tmp, "refuse");
    const cli = join(ROOT, "bin", "bloodpact.mjs");
    const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: demoDir, encoding: "utf8" });
    try {
      const made = spawnSync(process.execPath, [cli, "new", demoDir, "--local", join(ROOT, "pkg", "bloodpact")], { encoding: "utf8" });
      assert.equal(made.status, 0, made.stderr);
      const lib = readFileSync(join(demoDir, "lib.blood"), "utf8");
      const cases = [
        ["@derive(bloodpact.Api) pub service Bad { fn go(when: (u32, u32)) }", /go\.when: this type cannot cross/],
        ["@derive(bloodpact.Api) pub service Bad { fn go(m: std.Map<str, u32>) }", /go\.m: `.*Map.*` cannot cross/],
        ["@derive(bloodpact.Api) pub service Bad { fn go() -> (u32, u32) }", /the result of go: this type cannot cross/],
        ["@derive(bloodpact.Api) pub service Bad { fn go(mut n: u32) }", /go\.n: `mut` parameters/],
        ["@derive(bloodpact.Api) pub service Bad { fn go_on(); fn goOn() }", /two operations export the name `goOn`/],
        ["@derive(bloodpact.Api) pub service Bad { fn delete() }", /`delete` is a reserved word/],
        ["@derive(bloodpact.Api) pub service Bad { fn go(a_b: u32, aB: u32) }", /go\.aB: another name here is also `aB`/],
        ["@derive(bloodpact.Data) pub struct Twin { a_b: u32, aB: u32 }", /aB: another name here is also `aB`/],
        ["@derive(bloodpact.Api) pub service Bad { @bloodpact.async fn go(v: Vec<bloodpact.Value>) }", /go\.v: `bloodpact\.Value` cannot be used in an async/],
        ["@derive(bloodpact.Data) pub struct Tree { kids: Vec<Tree> }", /kids: recursive types cannot cross/],
        ["@derive(bloodpact.Data) pub struct Twice { v: Option<Option<u32>> }", /v: .*nested `Option`/],
      ];
      for (const [source, expected] of cases) {
        writeFileSync(join(demoDir, "lib.blood"), `${lib}\n${source}\n`);
        const res = run("check");
        assert.notEqual(res.status, 0, source);
        assert.match(res.stdout + res.stderr, expected);
      }
      const twoNames = lib.replace("    fn add(", "    fn one() -> Item\n    fn two() -> demo_other.Item\n    fn add(")
        .replace("    fn add(a: i32, b: i32) -> i32 {", "    fn one() -> Item { Item { n: 1 } }\n    fn two() -> demo_other.Item { demo_other.Item { n: 1 } }\n    fn add(a: i32, b: i32) -> i32 {");
      writeFileSync(join(demoDir, "lib.blood"), `${twoNames}\n@derive(bloodpact.Data)\npub struct Item { n: u32 }\n@derive(bloodpact.Data)\npub struct demo_other.Item { n: u32 }\n`);
      const built = run("build", "--esm");
      assert.notEqual(built.status, 0);
      assert.match(built.stdout + built.stderr, /would both be the TypeScript type `Item`/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

const CLI = join(ROOT, "bin", "bloodpact.mjs");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf8");
const bloodBlocks = (markdown) => [...markdown.matchAll(/```blood\n(.*?)```/gs)].map((m) => m[1]);

/** Scaffolds an addon with a new `lib.blood` and passes `run`, a CLI runner, to `check`. */
function withAddon(name, lib, check) {
  const tmp = mkdtempSync(join(tmpdir(), "bloodpact-addon-"));
  const dir = join(tmp, name);
  try {
    const made = spawnSync(process.execPath, [CLI, "new", dir, "--local", join(ROOT, "pkg", "bloodpact")], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    writeFileSync(join(dir, "lib.blood"), lib);
    const run = (...args) => {
      const res = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
      assert.equal(res.status, 0, res.stdout + res.stderr);
      return res.stdout;
    };
    check(dir, run);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const entryPoints = (service, layers) => `
@c_fn("bloodpact_dispatch")
pub fn dispatch(env: u64, info: u64) -> u64 {
    ${layers}
}

@export("napi_register_module_v1")
pub fn napi_register_module_v1(env: u64, exports: u64) -> u64 {
    provide { bloodpact.sys.Napi } { ${service}.Node.register(env, exports) }
}
`;

describe("addons that register exports by hand", () => {
  it("still build and run, including the documented async example", () => {
    const asyncExample = bloodBlocks(read("skills", "bloodpact", "references", "api.md")).at(-1);
    assert.match(asyncExample, /spawn_async_i64/);
    withAddon("manual", `namespace manual\n\n${read("fixtures", "manual.blood")}\n${asyncExample}`, (dir, run) => {
      run(CLI, "build", "--esm");
      assert.match(readFileSync(join(dir, "index.d.ts"), "utf8"), /function greet\(\.\.\.args: unknown\[\]\): unknown;/);
      const out = run("--input-type=module", "-e", `
        import { greet, add, describe, reverse, asyncSum } from "./index.mjs";
        const thrown = (fn) => { try { fn(); } catch (e) { return [e.name, e.code ?? null]; } };
        console.log(JSON.stringify([
          greet("Node"), add(20, 22), describe(["a", "b"]), describe([], 1).extra, [...reverse(Buffer.from([1, 2, 3]))],
          await asyncSum(100), thrown(() => greet(1)), thrown(() => add(1)),
          thrown(() => add(9223372036854774784, 9223372036854774784)), add(1, 2),
        ]));`);
      assert.deepEqual(JSON.parse(out), [
        "Hello, Node!", 42, { count: 2, names: ["a", "b"], extra: false }, true, [3, 2, 1],
        5050, ["TypeError", null], ["TypeError", null], ["Error", "ERR_BLOOD_TRAP"], 3,
      ]);
    });
  });
});

describe("documentation", () => {
  it("has a skill example that works with bloodpact fetched from Git, as in a real project", () => {
    const example = bloodBlocks(read("skills", "bloodpact", "SKILL.md"))[0].replace("namespace my_addon", "namespace fetched");
    const extra = `
@derive(bloodpact.Data)
pub struct Halved { value: u32, label: Option<str> }
@derive(bloodpact.Data)
pub enum Refused { Odd { value: u32 } }
`;
    const lib = example
      .replace("    fn add(a: i32, b: i32) -> i32\n", "    fn add(a: i32, b: i32) -> i32\n    @bloodpact.async fn halve(n: u32) -> Halved fails { Refused }\n")
      .replace("{ a + b }\n", `{ a + b }
    fn halve(n: u32) -> Halved fails { Refused } {
        if n % 2 == 1 { fail Refused.Odd { value: n } }
        Halved { value: n / 2, label: .None }
    }
`);
    assert.match(lib, /fn halve\(n: u32\) -> Halved fails \{ Refused \} \{/);
    withAddon("fetched", lib + extra, (dir, run) => {
      const repo = join(dir, "..", "repo");
      cpSync(join(ROOT, "pkg", "bloodpact"), join(repo, "pkg", "bloodpact"), { recursive: true });
      const git = (...args) => {
        const id = ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
        const res = spawnSync("git", [...id, ...args], { cwd: repo, encoding: "utf8" });
        assert.equal(res.status, 0, res.stderr);
        return res.stdout.trim();
      };
      git("init", "-q");
      git("add", "-A");
      git("commit", "-qm", "snapshot");
      const source = `.Git { url: "${pathToFileURL(repo)}", rev: "${git("rev-parse", "HEAD")}", path: "pkg/bloodpact" }`;
      const manifest = readFileSync(join(dir, "package.blood"), "utf8");
      const pinned = manifest.replace('.Path { path: "vendor/bloodpact" }', source);
      assert.notEqual(pinned, manifest);
      writeFileSync(join(dir, "package.blood"), pinned);
      rmSync(join(dir, "vendor"), { recursive: true });
      rmSync(join(dir, "workspace.blood"));
      rmSync(join(dir, "package.lock"), { force: true });

      run(CLI, "build", "--esm");
      const out = run("--input-type=module", "-e", `
        import { greet, add, halve } from "./index.mjs";
        const err = await halve(3).catch((e) => e);
        console.log(JSON.stringify([greet("Git"), add(1, 2), await halve(8), err.name, err.type, err.value]));`);
      assert.deepEqual(JSON.parse(out), [
        "Hello from Blood, Git!", 3, { value: 4 }, "BloodError", "fetched.Refused", { $: "Odd", value: 3 },
      ]);
    });
  });

  it("has README examples that compile", () => {
    const [main, ...others] = bloodBlocks(read("README.md"));
    withAddon("readme", [main.replace("namespace my_addon", "namespace readme"), ...others].join("\n"), (_dir, run) => {
      run(CLI, "check");
    });
  });

  it("has a native state example that works", () => {
    const [provide, state] = bloodBlocks(read("skills", "bloodpact", "references", "api.md"));
    const lib = `namespace state\n\n${state}${entryPoints("Counters", provide.trim().replaceAll("Addon.", "Counters."))}`;
    withAddon("state", lib, (_dir, run) => {
      run(CLI, "build", "--esm");
      const out = run("--input-type=module", "-e", `
        import * as m from "./index.mjs";
        const c = m.create(10);
        console.log(m.add(c, 5), m.drop(c), m.drop(c));`);
      assert.equal(out, "15 true false\n");
    });
  });

  it("lists every command, option and bloodpact.Node function", () => {
    const cli = read("bin", "bloodpact.mjs");
    const skill = read("skills", "bloodpact", "SKILL.md");
    const readme = read("README.md");
    const commands = [...cli.matchAll(/cmd === "([a-z-]+)"/g)].map((m) => m[1]);
    const options = [...cli.matchAll(/arg === "(--[a-z-]+)"/g)].map((m) => m[1]);
    assert.ok(commands.length >= 8 && options.length >= 9);
    for (const command of commands) {
      assert.ok(skill.includes(`bloodpact ${command}`), `SKILL.md is missing \`bloodpact ${command}\``);
      assert.ok(readme.includes(`bloodpact ${command}`), `README.md is missing \`bloodpact ${command}\``);
    }
    for (const option of options) assert.ok(readme.includes(option), `README.md is missing ${option}`);

    const service = /pub service Node \{(.*?)\n\}/s.exec(read("pkg", "bloodpact", "node.blood"))[1];
    const documented = [...read("skills", "bloodpact", "references", "api.md").matchAll(/^- `([a-z0-9_]+)\(/gm)].map((m) => m[1]);
    assert.deepEqual(documented.sort(), [...service.matchAll(/^    fn ([a-z0-9_]+)\(/gm)].map((m) => m[1]).sort());
  });
});

describe("bloodpact CLI end-to-end", () => {
  it("lets exports share names with the loader's own code", () => {
    const names = ["addon", "require", "process", "createRequire", "triple"];
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-names-"));
    try {
      cpSync(join(ROOT, ".bloodpact", "core.node"), join(tmp, "demo.node"));
      writeFileSync(join(tmp, "plain.mjs"), core.generateEsmWrapper("./demo.node", names));
      writeFileSync(join(tmp, "platform.mjs"), core.generatePlatformLoader("demo", "demo", names));
      const script = 'for (const f of ["plain", "platform"]) console.log(Object.keys(await import(`./${f}.mjs`)).length);';
      const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: tmp, encoding: "utf8" });
      assert.equal(res.stdout, "6\n6\n", res.stderr);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("names the Blood version it needs", { skip: process.platform === "win32" }, () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-version-"));
    try {
      const fake = join(tmp, "blood");
      writeFileSync(fake, "#!/bin/sh\necho 'blood 0.0.23 (#abc)'\n", { mode: 0o755 });
      const res = spawnSync(process.execPath, [join(ROOT, "bin", "bloodpact.mjs"), "check"], {
        cwd: tmp, encoding: "utf8", env: { ...process.env, BLOOD_BIN: fake },
      });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /needs Blood 0\.0\.26 or newer, but '.*' is 0\.0\.23/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("scaffolds, builds, and tests a brand-new standalone addon via `bloodpact new`", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-e2e-"));
    const demoDir = join(tmp, "demo-addon");
    const cli = join(ROOT, "bin", "bloodpact.mjs");
    const localPkg = join(ROOT, "pkg", "bloodpact");
    try {
      const r1 = spawnSync(process.execPath, [cli, "new", demoDir, "--local", localPkg], { encoding: "utf8" });
      assert.equal(r1.status, 0, r1.stderr);

      const r2 = spawnSync(process.execPath, [cli, "build", "--esm"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r2.status, 0, r2.stderr);
      assert.ok(existsSync(join(demoDir, "package.lock")), "first build must create package.lock");

      assert.match(
        readFileSync(join(demoDir, "index.d.ts"), "utf8"),
        /Greets someone by name\.\n \*\/\nexport declare function greet\(name: string\): string;/,
      );

      const r3 = spawnSync(process.execPath, [cli, "test"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r3.status, 0, r3.stderr);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("builds target-named binary, runs prepublish, and generates CI workflows", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-dist-"));
    const demoDir = join(tmp, "dist-addon");
    const cli = join(ROOT, "bin", "bloodpact.mjs");
    const localPkg = join(ROOT, "pkg", "bloodpact");
    try {
      const r1 = spawnSync(process.execPath, [cli, "new", demoDir, "--local", localPkg], { encoding: "utf8" });
      assert.equal(r1.status, 0, r1.stderr);

      const r2 = spawnSync(process.execPath, [cli, "build", "--target-name", "--esm"], {
        cwd: demoDir,
        encoding: "utf8",
      });
      assert.equal(r2.status, 0, r2.stderr);

      // Platform-aware loader should load the target-named .node binary cleanly
      const r3 = spawnSync(process.execPath, [cli, "test"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r3.status, 0, r3.stderr);

      const r4 = spawnSync(process.execPath, [cli, "prepublish"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r4.status, 0, r4.stderr);

      const rootPkg = JSON.parse(readFileSync(join(demoDir, "package.json"), "utf8"));
      assert.equal(rootPkg.optionalDependencies["dist-addon-darwin-arm64"], "0.1.0");
      assert.equal(rootPkg.optionalDependencies["dist-addon-linux-x64-gnu"], "0.1.0");
      assert.equal(rootPkg.optionalDependencies["dist-addon-linux-arm64-gnu"], "0.1.0");

      const currentTarget =
        process.platform === "darwin" ? "darwin-arm64" : `linux-${process.arch}-gnu`;
      assert.ok(existsSync(join(demoDir, "npm", currentTarget, `dist_addon.${currentTarget}.node`)));
      assert.ok(existsSync(join(demoDir, "npm", currentTarget, "package.json")));

      const r5 = spawnSync(process.execPath, [cli, "init-ci"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r5.status, 0, r5.stderr);
      assert.ok(existsSync(join(demoDir, ".github", "workflows", "ci.yml")));
      assert.ok(existsSync(join(demoDir, ".github", "workflows", "release.yml")));

      const pkgBeforeBootstrap = readFileSync(join(demoDir, "package.json"), "utf8");
      const r6 = spawnSync(process.execPath, [cli, "bootstrap-npm", "--dry-run"], {
        cwd: demoDir,
        encoding: "utf8",
      });
      assert.equal(r6.status, 0, r6.stderr);
      // Root package MUST be published before platform packages
      const rootIdx = r6.stdout.indexOf("would publish dist-addon@0.0.0-bootstrap");
      const darwinIdx = r6.stdout.indexOf("would publish dist-addon-darwin-arm64@0.0.0-bootstrap");
      assert.ok(rootIdx !== -1 && darwinIdx !== -1, r6.stdout);
      assert.ok(rootIdx < darwinIdx, "root package must be published before platform packages");
      assert.match(r6.stdout, /https:\/\/www\.npmjs\.com\/package\/dist-addon\/access/);
      // bootstrap-npm must not mutate root package.json
      assert.equal(readFileSync(join(demoDir, "package.json"), "utf8"), pkgBeforeBootstrap);

      // prepublish must emit the do-not-commit reminder
      assert.match(r4.stdout, /do not commit this change to git/i);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
