import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { after, before, describe, it } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const core = createRequire(import.meta.url)("../.bloodpact/core.node");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("bloodpact self-hosted core addon", () => {
  it("parses package.blood manifests into JS objects", () => {
    const manifestSrc = readFileSync(join(ROOT, "pkg", "core", "package.blood"), "utf8");
    const parsed = core.parseManifest(manifestSrc);
    assert.deepEqual(parsed, {
      name: "core",
      version: "0.1.0",
      hasFfi: true,
    });
  });

  it("generates an ESM wrapper", () => {
    const mjs = core.generateEsmWrapper("./core.node", ["ping", "parseManifest"]);
    assert.match(mjs, /createRequire\(import\.meta\.url\)\("\.\/core\.node"\)/);
    assert.match(mjs, /export \{ \$ping as ping, \$parseManifest as parseManifest \};/);
    assert.match(mjs, /export default addon;/);
  });

  it("generates platform-aware loader, platform package.json, and CI/Release workflows", () => {
    const loader = core.generatePlatformLoader("demo", "@acme/demo", ["greet", "add"]);
    assert.match(loader, /darwin-arm64/);
    assert.match(loader, /@acme\/demo-\$\{triple\}/);
    assert.match(loader, /export \{ \$greet as greet, \$add as add \};/);

    const macPkg = JSON.parse(
      core.generatePlatformPkgJson({
        pkgName: "@acme/demo-darwin-arm64", version: "1.2.3", binaryFile: "demo.darwin-arm64.node", triple: "darwin-arm64", license: "MIT", repoUrl: "",
      }),
    );
    assert.deepEqual(macPkg.os, ["darwin"]);
    assert.deepEqual(macPkg.cpu, ["arm64"]);
    assert.equal(macPkg.libc, undefined);

    const linPkg = JSON.parse(
      core.generatePlatformPkgJson({
        pkgName: "@acme/demo-linux-x64-gnu", version: "1.2.3", binaryFile: "demo.linux-x64-gnu.node", triple: "linux-x64-gnu", license: "MIT", repoUrl: "",
      }),
    );
    assert.deepEqual(linPkg.os, ["linux"]);
    assert.deepEqual(linPkg.cpu, ["x64"]);
    assert.deepEqual(linPkg.libc, ["glibc"]);

    assert.match(core.generateCiYml(), /ubuntu-24\.04-arm/);
    assert.match(core.generateReleaseYml("demo"), /npx bloodpact prepublish --artifacts artifacts/);
  });
});

describe("exported functions", () => {
  let types, dir;
  before(async () => {
    dir = join(mkdtempSync(join(tmpdir(), "bloodpact-types-")), "types");
    scaffold(dir, `namespace types\n\n${read("fixtures", "types.blood")}`);
    const manifest = join(dir, "package.blood");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace("deps: [", 'deps: [\n        Dep { name: "image", source: .Blood }'));
    runIn(dir, CLI, "build");
    types = await import(pathToFileURL(join(dir, "index.mjs")));
  });
  after(() => rmSync(dirname(dir), { recursive: true, force: true }));

  const scalars = {
    byte: 255, short: 65535, word: 2 ** 32 - 1, tiny: -128, small: -32768, int: -(2 ** 31), single: 0.5,
    big: -(2n ** 63n), huge: 2n ** 64n - 1n,
  };

  it("round-trips every number type at its limits", () => {
    assert.deepEqual(types.echoScalars(scalars), scalars);
    for (const n of [2n ** 53n - 1n, 2n ** 53n + 1n, 2n ** 63n - 1n, -(2n ** 53n) - 1n]) {
      assert.equal(types.echoScalars({ ...scalars, big: n }).big, n);
    }
    assert.equal(types.echoScalars({ ...scalars, huge: 2n ** 53n + 1n }).huge, 2n ** 53n + 1n);
  });

  it("rejects numbers outside a type's range", () => {
    const bad = {
      byte: 256, short: -1, word: 2 ** 32, tiny: 128, small: 1.5, int: 2 ** 31, single: "1",
      big: 2n ** 63n, huge: -1n,
    };
    for (const [key, value] of Object.entries(bad)) {
      assert.throws(() => types.echoScalars({ ...scalars, [key]: value }), (err) => {
        assert.equal(err.name, "TypeError");
        assert.ok(err.message.startsWith(`value.${key}: `), err.message);
        return true;
      });
    }
    assert.throws(() => types.echoScalars({ ...scalars, big: 1 }), { message: "value.big: expected bigint, got number" });
  });

  it("round-trips enums as strings and tagged objects", () => {
    for (const shape of ["dot", { $: "circle", radius: 1.5 }, { $: "pair", _0: 3, _1: "x" }, { $: "pair", _0: 3 }]) {
      assert.deepEqual(types.echoShape(shape), shape);
    }
    for (const bad of ["circle", { $: "dot" }, { $: "nope" }, {}, null, 1]) {
      assert.throws(() => types.echoShape(bad), {
        name: "TypeError",
        message: 'value: expected "dot" or { $: "circle" } or { $: "pair" }',
      });
    }
    assert.throws(() => types.echoShape({ $: "circle" }), { message: "value.radius: expected number, got undefined" });
  });

  it("round-trips nested arrays, bytes, optionals and passed-through values", () => {
    const anyValue = Symbol("same");
    const out = types.echoNested({
      shapes: ["dot", { $: "circle", radius: 2 }], grid: [[1, 2], []], blobs: [new Uint8Array([1, 2])],
      maybe: ["a", undefined, null], anyValue,
    });
    assert.deepEqual(out.shapes, ["dot", { $: "circle", radius: 2 }]);
    assert.deepEqual(out.grid, [[1, 2], []]);
    assert.deepEqual([...out.blobs[0]], [1, 2]);
    assert.deepEqual(out.maybe, ["a", undefined, undefined]);
    assert.equal(out.anyValue, anyValue);
    assert.throws(
      () => types.echoNested({ shapes: [], grid: [[1], [2, "x"]], blobs: [], maybe: [], anyValue }),
      { message: "value.grid[1][1]: expected number, got string" },
    );
  });

  it("accepts only Uint8Array as bytes", () => {
    assert.deepEqual([...types.reverse(new Uint8Array([1, 2, 3]).subarray(1))], [3, 2]);
    for (const bad of [new Float64Array(1), new Uint8ClampedArray(1), new DataView(new ArrayBuffer(8)), [1]]) {
      assert.throws(() => types.reverse(bad), { name: "TypeError" });
    }
  });

  it("fills in defaults and checks options", () => {
    const defaults = { scale: 100, fit: "cover", tags: ["none"] };
    assert.deepEqual(types.echoOptions(), defaults);
    assert.deepEqual(types.echoOptions({}), defaults);
    assert.deepEqual(types.echoOptions({ fit: "fillAll", label: "x" }), { ...defaults, fit: "fillAll", label: "x" });
    assert.throws(() => types.echoOptions([]), { name: "TypeError", message: "options: expected object, got array" });
    assert.throws(() => types.echoOptions(null), { message: "options: expected object, got null" });
    assert.throws(() => types.echoOptions({ scale: null }), { message: "options.scale: expected number, got null" });
    assert.throws(() => types.echoOptions({ scale: 0 }), { name: "TypeError", message: "options.scale: must satisfy `value > 0`" });
    assert.throws(() => types.echoOptions({ fit: "Cover" }), { message: 'options.fit: expected "cover" or "fillAll"' });
    assert.throws(() => types.area(0, 1), { name: "TypeError", message: "width: must satisfy `value > 0`" });
  });

  it("converts tuples, arrays, slices and generic types", () => {
    assert.deepEqual(types.echoPairs([[1, "a"], [2, "b"]]), [[1, "a"], [2, "b"]]);
    assert.throws(() => types.echoPairs([[1]]), { message: "pairs[0]: expected an array of 2, got object" });
    assert.deepEqual(types.array(), [1, 2, 3]);
    assert.equal(types.total([1, 2, 3]), 6);
    assert.deepEqual(types.pageOf(["a"]), { items: ["a"], next: 2 });
    assert.deepEqual(types.pageOfNumbers([1]), { items: [1] });
    assert.ok(Buffer.isBuffer(types.reverse(new Uint8Array())));
  });

  it("uses types from other packages without redeclaring them", () => {
    const report = types.diffSolid(2);
    assert.equal(report.exact, 4n);
    assert.equal(report.histogram.length, 256);
    assert.throws(() => types.inspect(new Uint8Array([1])), { name: "BloodError", code: "unsupported", type: "image.Error", value: "unsupported" });
  });

  it("gives functions the host and their own services", async () => {
    assert.equal(types.home(), process.env.HOME);
    assert.equal(await types.readText(join(dir, "package.json")), readFileSync(join(dir, "package.json"), "utf8"));
    const missing = join(dir, "missing");
    await assert.rejects(types.readText(missing), { code: "ioError", type: "std.sys.IoError", value: { kind: "notFound", path: missing } });
  });

  it("keeps native state behind handles", () => {
    const counter = types.counterNew(10);
    assert.equal(types.counterAdd(counter, 5), 15);
    assert.equal(types.counterDrop(counter), true);
    assert.equal(types.counterDrop(counter), false);
    assert.throws(() => types.counterAdd(counter, 1), { message: "Counter has been dropped" });
    assert.throws(() => types.counterAdd({}, 1), { name: "TypeError" });
  });

  it("throws declared failures as BloodError", () => {
    const caught = (kind) => {
      try {
        types.failWith(kind);
      } catch (err) {
        assert.ok(err instanceof Error);
        return { name: err.name, code: err.code, type: err.type, message: err.message, value: err.value };
      }
    };
    assert.deepEqual(caught("rejected"), {
      name: "BloodError", code: "rejected", type: "types.Rejected", message: "not allowed", value: { message: "not allowed", code: 7 },
    });
    assert.deepEqual(caught("busy"), {
      name: "BloodError", code: "tooBusy", type: "types.Broken", message: "Too busy (retryAfter: 30, zone: a)",
      value: { $: "tooBusy", retryAfter: 30, zone: "a" },
    });
    assert.deepEqual(caught("offline"), {
      name: "BloodError", code: "offline", type: "types.Broken", message: "The service is offline.", value: "offline",
    });
  });

  it("throws when Blood code crashes, and keeps working", () => {
    assert.throws(() => types.total([2 ** 32 - 1, 1]), (err) => {
      assert.equal(err.code, "ERR_BLOOD_TRAP");
      assert.match(err.message, /integer_overflow/);
      return true;
    });
    assert.equal(types.total([1, 2]), 3);
  });

  it("keeps error messages that contain NUL", () => {
    assert.throws(() => types.failWith("nul"), { name: "Error", message: "a\0b" });
  });

  it("passes on exceptions thrown while reading arguments", () => {
    const boom = new RangeError("from a getter");
    assert.throws(() => types.echoScalars({ get byte() { throw boom; } }), (err) => err === boom);
  });

  it("runs async operations off the JS thread with any data type", async () => {
    const pending = types.sum([1, 2, 3], 10);
    assert.ok(pending instanceof Promise);
    assert.equal(await pending, 60);
    assert.equal(await types.sum([]), 0);
    const bytes = new Uint8Array(100_000).fill(7);
    const shape = { $: "pair", _0: 1, _1: "x" };
    const out = await types.echoLater(scalars, shape, bytes);
    assert.deepEqual({ value: out.value, shape: out.shape }, { value: scalars, shape });
    assert.deepEqual(new Uint8Array(out.bytes), bytes);
    const many = await Promise.all(Array.from({ length: 500 }, (_, i) => types.sum([i, 1])));
    assert.deepEqual(many, Array.from({ length: 500 }, (_, i) => i + 1));
  });

  it("keeps the event loop running during async operations", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await types.spin(200);
    clearInterval(timer);
    assert.ok(ticks >= 5, `only ${ticks} ticks`);
  });

  it("copies async arguments before returning", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const pending = types.echoLater(scalars, "dot", bytes);
    bytes.fill(9);
    assert.deepEqual([...(await pending).bytes], [1, 2, 3]);
  });

  it("rejects async failures, bad arguments and crashes", async () => {
    await assert.rejects(types.failLater("rejected"), {
      name: "BloodError", code: "rejected", type: "types.Rejected", message: "not allowed", value: { message: "not allowed", code: 7 },
    });
    await assert.rejects(types.failLater("busy"), { code: "tooBusy", value: { $: "tooBusy", retryAfter: 30, zone: "a" } });
    await assert.rejects(types.failLater("type"), { name: "TypeError", message: "wrong kind" });
    await assert.rejects(types.failLater("other"), { name: "Error", message: "a\0b" });
    await assert.rejects(types.sum("x"), { name: "TypeError", message: "values: expected array, got string" });
    await assert.rejects(types.sum([2 ** 32 - 1, 1]), { code: "ERR_BLOOD_TRAP", message: /integer_overflow/ });
    const boom = new RangeError("from a getter");
    await assert.rejects(types.echoLater({ get byte() { throw boom; } }, "dot", new Uint8Array()), (err) => err === boom);
    assert.equal(await types.sum([1]), 1);
  });

  it("survives a worker thread that exits during async operations", async () => {
    const addon = JSON.stringify(join(dir, "types.node"));
    const source = `const types = require(${addon});
      for (let i = 0; i < 20; i++) types.spin(20);
      types.sum([1, 2]).then((n) => require("node:worker_threads").parentPort.postMessage(n));`;
    const script = `const { Worker } = require("node:worker_threads");
      const w = new Worker(${JSON.stringify(source)}, { eval: true });
      setTimeout(() => w.terminate().then(() => console.log("terminated")), 60);`;
    const res = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    assert.deepEqual({ status: res.status, signal: res.signal }, { status: 0, signal: null }, res.stderr);
    assert.match(res.stdout, /terminated/);
  });

  it("runs in several worker threads at once", async () => {
    const source = `const types = require(${JSON.stringify(join(dir, "types.node"))});
      (async () => {
        let n = 0;
        for (let i = 0; i < 200; i++) {
          n += types.total([i]) + (await types.sum([1, 2]));
          try { types.failWith("busy"); } catch { n++; }
        }
        require("node:worker_threads").parentPort.postMessage(n);
      })();`;
    const run = async () => (await once(new Worker(source, { eval: true }), "message"))[0];
    assert.deepEqual(await Promise.all(Array.from({ length: 6 }, run)), Array(6).fill(19900 + 600 + 200));
  });

  it("frees arguments, results and errors", async () => {
    // Every case moves 2 GB in all, so a leak of either side is far above the limit.
    const big = new Uint8Array(1_000_000);
    const text = "x".repeat(1_000_000);
    const cases = {
      result: () => types.reverse(big),
      badArgument: () => assert.throws(() => types.echoPairs([[1, text], [1]])),
      failure: () => assert.throws(() => types.readBack(text)),
      async: () => types.echoLater(scalars, "dot", big),
    };
    for (const [name, call] of Object.entries(cases)) {
      const before = process.memoryUsage().rss;
      for (let i = 0; i < 2000; i++) {
        await call();
        // Node frees buffers and handles between turns of the event loop.
        if (i % 20 === 0) await new Promise((done) => setImmediate(done));
      }
      const grown = (process.memoryUsage().rss - before) / 1e6;
      assert.ok(grown < 700, `${name} grew by ${grown.toFixed()} MB`);
    }
  });

  it("generates declarations that TypeScript checks", () => {
    assert.deepEqual(Object.keys(types.default), types.default.__bloodpact.exports);
    cpSync(join(ROOT, "fixtures", "types.mts"), join(dir, "types.mts"));
    const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
    const roots = ["--typeRoots", join(ROOT, "node_modules", "@types"), "--types", "node"];
    runIn(dir, tsc, "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", ...roots, "types.mts");
  });

  it("refuses unsupported declarations at build time and names where they are", () => {
    const cases = [
      ["Export", "fn go(m: std.Map<str, u32>)", /m: `std\.Map` cannot cross/],
      ["Export", "fn go(mut n: u32)", /n: `mut` parameters/],
      ["Export", "fn delete()", /`delete` is a reserved word/],
      ["Export", "fn go(a_b: u32, aB: u32)", /aB: another name here is also `aB`/],
      ["Export", "fn go(t: Twin)", /t\.aB: another name here is also `aB`/],
      ["Export", "fn go(t: Tree)", /recursive types cannot cross/],
      ["Export", "fn go(v: Option<Option<u32>>)", /v: .*nested `Option`/],
      ["Export", "fn go(s: Secret)", /s: `refuse\.Secret` has a private field, `key`/],
      ["Export", "fn go(a: Row)", /a\.cells: use a `Vec` here/],
      ["Async", "fn go(v: Vec<bloodpact.Value>)", /v: `bloodpact\.Value` cannot be used in an async/],
      ["Async", "fn go() needs { bloodpact.Node }", /cannot need `bloodpact\.Node`/],
    ];
    const shared = `namespace refuse
pub struct Twin { a_b: u32, aB: u32 }
pub struct Tree { kids: Vec<Tree> }
pub struct Secret { priv key: u32 }
pub struct Row { cells: [u32; 4] }
`;
    withAddon("refuse", shared, (dir) => {
      const check = (source) => {
        writeFileSync(join(dir, "lib.blood"), source);
        const res = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8" });
        assert.notEqual(res.status, 0, source);
        assert.ok(!existsSync(join(dir, "bloodpact_entry.blood")), "a failed build must remove its entry file");
        return res.stdout + res.stderr;
      };
      for (const [derive, fn, expected] of cases) assert.match(check(`${shared}@derive(bloodpact.${derive})\npub ${fn} {}\n`), expected);
      assert.match(check(shared), /exports nothing/);
      assert.match(check(`${shared}@derive(bloodpact.Export)\npriv fn go() {}\n`), /'refuse\.go' must be pub/);
      const twice = "@derive(bloodpact.Export)\npub fn go_on() {}\n@derive(bloodpact.Export)\npub fn goOn() {}\n";
      assert.match(check(shared + twice), /both export `goOn`/);
      assert.match(check(`${shared}pub fn go( {`), /Could not read 'refuse':\n.*syntax_error/);
    });
  });
});

const CLI = join(ROOT, "bin", "bloodpact.mjs");
const read = (...path) => readFileSync(join(ROOT, ...path), "utf8");
const bloodBlocks = (markdown) => [...markdown.matchAll(/```blood\n(.*?)```/gs)].map((m) => m[1]);

function runIn(cwd, ...args) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return res.stdout;
}

/** Scaffolds an addon in `dir` with a new `lib.blood`. */
function scaffold(dir, lib) {
  runIn(ROOT, CLI, "new", dir, "--local", join(ROOT, "pkg", "bloodpact"));
  writeFileSync(join(dir, "lib.blood"), lib);
}

/** Scaffolds an addon in a temporary directory and passes `run`, a CLI runner, to `check`. */
function withAddon(name, lib, check) {
  const tmp = mkdtempSync(join(tmpdir(), "bloodpact-addon-"));
  const dir = join(tmp, name);
  try {
    scaffold(dir, lib);
    check(dir, (...args) => runIn(dir, ...args));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

describe("addons with more than one file or package", () => {
  it("exports from every file, names clashing types apart, and uses a dependency's services", () => {
    const lib = `namespace multi
pub struct Item { id: u32 = 1, note: str = "none" }
pub struct ItemInput { id: u32 }
pub struct Counter { count: u32 }
pub enum Choice<T> { Nothing, Picked { value: T, weight: u32 = 5 } }

@derive(bloodpact.Export)
pub fn item(value: Item) -> Item { value.clone() }
@derive(bloodpact.Export)
pub fn item_input(value: ItemInput) -> ItemInput { value.clone() }
@derive(bloodpact.Export)
pub fn Counter.next(c: Counter) -> Counter { Counter { count: c.count + 1 } }
@derive(bloodpact.Export)
pub fn choose(value: Choice<str>) -> Choice<str> { value.clone() }
@derive(bloodpact.Export)
pub fn setting() -> str needs { helper.Setting } { helper.Setting.value() }
@derive(bloodpact.Async)
pub fn setting_later() -> str needs { helper.Setting } { helper.Setting.value() }
`;
    withAddon("multi", lib, (dir, run) => {
      mkdirSync(join(dir, "deep", "er"), { recursive: true });
      writeFileSync(join(dir, "deep", "er", "more.blood"), `namespace multi.deep
pub struct Item { name: str }
@derive(bloodpact.Export)
pub fn named(name: str) -> Item { Item { name: name.clone() } }
`);
      mkdirSync(join(dir, "vendor", "helper"));
      writeFileSync(join(dir, "vendor", "helper", "package.blood"), 'Package { name: "helper" }\n');
      writeFileSync(join(dir, "vendor", "helper", "lib.blood"), `namespace helper
pub service Source default Source.FromEnv { fn read() -> str }
pub layer Source.FromEnv: Source needs { std.sys.Env } {
    fn read() -> str { std.sys.Env.var("BLOODPACT_SETTING") ?? "unset" }
}
pub service Setting { fn value() -> str }
priv fn load() -> str needs { Source } { Source.read() }
pub layer Setting.Live: Setting needs { Source } {
    let read_once: str = load()
    fn value() -> str { read_once.clone() }
}
`);
      const edit = (file, from, to) => {
        const path = join(dir, file);
        const before = readFileSync(path, "utf8");
        assert.ok(before.includes(from), before);
        writeFileSync(path, before.replace(from, to));
      };
      edit("workspace.blood", '"vendor/bloodpact"', '"vendor/bloodpact", "vendor/helper"');
      edit("package.blood", "deps: [", 'deps: [\n        Dep { name: "helper", source: .Path { path: "vendor/helper" } }');

      run(CLI, "build");
      const out = run("--input-type=module", "-e", `
        import * as m from "./index.mjs";
        const settings = [m.setting()];
        process.env.BLOODPACT_SETTING = "on";
        settings.push(m.setting(), await m.settingLater());
        console.log(JSON.stringify([
          m.item(), m.item({ note: "x" }), m.itemInput({ id: 3 }), m.next({ count: 1 }), m.named("a"),
          m.choose("nothing"), m.choose({ $: "picked", value: "v", weight: 2 }), settings,
        ]));`);
      // The setting changes because layers are created for each call.
      assert.deepEqual(JSON.parse(out), [
        { id: 1, note: "none" }, { id: 1, note: "x" }, { id: 3 }, { count: 2 }, { name: "a" },
        "nothing", { $: "picked", value: "v", weight: 2 }, ["unset", "on", "on"],
      ]);
      const dts = readFileSync(join(dir, "index.d.mts"), "utf8");
      const names = [...dts.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]);
      assert.equal(new Set(names).size, names.length, names.join());
      writeFileSync(join(dir, "use.mts"), `import { item, itemInput, named, choose } from "./index.mjs";
const note: string = item({ id: 2 }).note;
const id: number = itemInput({ id: 1 }).id;
const name: string = named("a").name;
choose({ $: "picked", value: "v", weight: 1 });
// @ts-expect-error id is required here
itemInput({});
void [note, id, name];
`);
      run(join(ROOT, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", "use.mts");
    });
  });

  it("provides every host service", () => {
    const services = ["Clock", "Dns", "Env", "Fs", "Net", "Poll", "Process", "Random", "Signals", "Stdio", "TlsRoots", "Tty", "Unix"];
    const lib = `namespace host
@derive(bloodpact.Export)
pub fn touch() -> bool needs { ${services.map((s) => `std.sys.${s}`).join(", ")} } { std.sys.Clock.now() > 0 }
`;
    withAddon("host", lib, (_dir, run) => {
      run(CLI, "build");
      assert.equal(run("-p", 'require("./host.node").touch()'), "true\n");
    });
  });

  it("explains a layer it cannot provide", () => {
    const lib = `namespace nolayer
pub service Db { fn n() -> u32 }
@derive(bloodpact.Export)
pub fn count() -> u32 needs { Db } { Db.n() }
`;
    withAddon("nolayer", lib, (dir) => {
      const res = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8" });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /'nolayer\.count' needs 'Db', but there is no layer 'nolayer\.Db\.Live'/);
      writeFileSync(join(dir, "lib.blood"), `${lib}pub layer Db.Live(size: u32): Db { fn n() -> u32 { size } }\n`);
      const params = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8" });
      assert.match(params.stderr, /its layer 'nolayer\.Db\.Live' takes parameters/);
    });
  });
});

describe("documentation", () => {
  it("has a skill example that works with bloodpact fetched from Git, as in a real project", () => {
    const example = bloodBlocks(read("skills", "bloodpact", "SKILL.md"))[0].replace("namespace my_addon", "namespace fetched");
    const extra = `
pub struct Halved { value: u32, label: Option<str> }
pub enum Refused { Odd { value: u32 } }
@derive(bloodpact.Async)
pub fn halve(n: u32) -> Halved fails { Refused } {
    if n % 2 == 1 { fail Refused.Odd { value: n } }
    Halved { value: n / 2, label: .None }
}
`;
    withAddon("fetched", example + extra, (dir, run) => {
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

      run(CLI, "build");
      const out = run("--input-type=module", "-e", `
        import { greet, add, halve } from "./index.mjs";
        const err = await halve(3).catch((e) => e);
        console.log(JSON.stringify([greet("Git"), add(1, 2), await halve(8), err.name, err.type, err.value]));`);
      assert.deepEqual(JSON.parse(out), [
        "Hello from Blood, Git!", 3, { value: 4 }, "BloodError", "fetched.Refused", { $: "odd", value: 3 },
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
    const [state] = bloodBlocks(read("skills", "bloodpact", "references", "api.md"));
    const lib = `namespace state\n\n${state}`;
    withAddon("state", lib, (_dir, run) => {
      run(CLI, "build");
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
    assert.ok(commands.length >= 8 && options.length >= 8);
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

  it("queues builds of the same addon and cleans up after an interrupted one", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-lock-"));
    const dir = join(tmp, "locked");
    const entry = join(dir, "bloodpact_entry.blood");
    const start = () => spawn(process.execPath, [CLI, "build"], { cwd: dir, detached: true, stdio: "ignore" });
    try {
      runIn(ROOT, CLI, "new", dir, "--local", join(ROOT, "pkg", "bloodpact"));
      const exits = await Promise.all([start(), start(), start()].map((build) => once(build, "exit")));
      assert.deepEqual(exits.map(([code]) => code), [0, 0, 0]);

      const lib = join(dir, "lib.blood");
      writeFileSync(lib, `${readFileSync(lib, "utf8")}\n@derive(bloodpact.Export)\npub fn more() -> u32 { 1 }\n`);
      const build = start();
      while (!existsSync(entry) && build.exitCode === null) await new Promise((done) => setTimeout(done, 2));
      assert.equal(build.exitCode, null, "the build ended before it could be interrupted");
      process.kill(-build.pid, "SIGINT"); // As Ctrl-C does, to the whole process group.
      await once(build, "exit");
      assert.ok(!existsSync(entry));

      writeFileSync(join(dir, ".bloodpact", "build.lock"), String(build.pid));
      runIn(dir, CLI, "build");
      assert.ok(!existsSync(join(dir, ".bloodpact", "build.lock")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects options it does not know", () => {
    for (const args of [["build", "--esm"], ["build", "--out"], ["new", "x", "--nmae", "y"]]) {
      const res = spawnSync(process.execPath, [CLI, ...args], { cwd: tmpdir(), encoding: "utf8" });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /Unknown or incomplete option '--/);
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

      const r2 = spawnSync(process.execPath, [cli, "build"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r2.status, 0, r2.stderr);
      assert.ok(existsSync(join(demoDir, "package.lock")), "first build must create package.lock");

      assert.match(
        readFileSync(join(demoDir, "index.d.mts"), "utf8"),
        /\/\*\* Greets someone by name\. \*\/\nexport declare function greet\(name: string\): string;/,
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

      const r2 = spawnSync(process.execPath, [cli, "build", "--target-name"], {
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
