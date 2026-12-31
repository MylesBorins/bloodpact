import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { CLI, ROOT, read, runIn, scaffold } from "../fixtures/addon.mjs";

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
    assert.throws(() => types.save(), {
      name: "BloodError", code: "diskFull", message: "The disk is full, so nothing was saved (free: 3)", value: { free: 3 },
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
    // Every case moves 600 MB in all, so a leak of either side is far above the limit.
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
      for (let i = 0; i < 600; i++) {
        await call();
        // Node frees buffers and handles between turns of the event loop.
        if (i % 20 === 0) await new Promise((done) => setImmediate(done));
      }
      const grown = (process.memoryUsage().rss - before) / 1e6;
      assert.ok(grown < 300, `${name} grew by ${grown.toFixed()} MB`);
    }
  });

  it("generates declarations that TypeScript checks", () => {
    assert.deepEqual(Object.keys(types.default), types.default.__bloodpact.exports);
    cpSync(join(ROOT, "fixtures", "types.mts"), join(dir, "types.mts"));
    const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
    const roots = ["--typeRoots", join(ROOT, "node_modules", "@types"), "--types", "node"];
    runIn(dir, tsc, "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", ...roots, "types.mts");
  });
});
