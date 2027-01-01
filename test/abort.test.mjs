import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { CLI, runIn, scaffold } from "../fixtures/addon.mjs";

const source = `namespace aborttest

@derive(bloodpact.Async)
pub fn add(a: u32, b: u32) -> u32 {
    a + b
}

@derive(bloodpact.Async)
pub fn one(a: u32) -> u32 {
    a
}

@derive(bloodpact.Async)
pub fn maybe(a: u32, tag: Option<u32>) -> u32 {
    match tag {
        .Some(v) => a + v
        .None => a
    }
}

@derive(bloodpact.Async)
pub fn mark(path: str, value: u32) -> u32 needs { std.sys.Fs } fails { std.sys.IoError } {
    std.sys.Fs.write(path, std.bytes.of_str("ran"))?
    value
}

@derive(bloodpact.Async)
pub fn serve_once(ready: str, cleaned: str) -> u32 needs { std.sys.Fs, std.sys.Net } fails { std.sys.IoError } {
    let listener = std.sys.Net.listen(std.sys.SocketAddr.V4 { ip: std.sys.Ipv4Addr.LOCALHOST, port: 0 }, std.sys.ListenOptions {})?
    defer {
        let _ = try { std.sys.Fs.write(cleaned, std.bytes.of_str("cleaned"))?; true } catch { std.sys.IoError { .. } => false }
        std.sys.Net.close_quiet(move listener)
    }
    let port = std.sys.Net.local_port(listener)?
    std.sys.Fs.write(ready, std.bytes.of_str("$port"))?
    let conn = std.sys.Net.accept(listener)?
    std.sys.Net.close_quiet(move conn)
    1
}

@derive(bloodpact.Async)
pub fn async_trap(value: u8) -> u8 {
    value + 1u8
}

@derive(bloodpact.Async)
pub fn crunch(ready: str, stopped: str) -> u32 needs { std.sys.Fs, std.tasks.Tasks } fails { std.sys.IoError } {
    std.sys.Fs.write(ready, std.bytes.of_str("ready"))?
    scope {
        let token = std.tasks.scope_token()
        // The deadline only stops a broken build from hanging the test.
        let end = std.perf.now_ns() + 10_000_000_000
        while std.perf.now_ns() < end {
            if std.tasks.CancelToken.is_cancelled(token) {
                std.sys.Fs.write(stopped, std.bytes.of_str("stopped"))?
                return 1
            }
        }
        0
    }
}
`;

const waitForFile = async (path) => {
  for (let i = 0; i < 10_000; i++) {
    if (existsSync(path)) return;
    await new Promise((done) => setImmediate(done));
  }
  throw new Error(`timed out waiting for ${path}`);
};

describe("Async AbortSignal", () => {
  let m, dir, nextPath;
  before(async () => {
    dir = join(mkdtempSync(join(tmpdir(), "bloodpact-abort-")), "aborttest");
    scaffold(dir, source);
    runIn(dir, CLI, "build");
    m = await import(pathToFileURL(join(dir, "index.mjs")));
    let counter = 0;
    nextPath = (name) => join(dir, `file-${counter++}-${name}`);
  });
  after(() => rmSync(dirname(dir), { recursive: true, force: true }));

  it("rejects already aborted calls without running them", async () => {
    const c = new AbortController();
    c.abort();
    const marker = nextPath("pre-aborted");
    const p = m.mark(marker, 7, { signal: c.signal });
    await assert.rejects(p, (err) => err === c.signal.reason && err.name === "AbortError");
    assert.equal(existsSync(marker), false);

    const custom = new AbortController();
    const reason = { custom: "reason" };
    custom.abort(reason);
    await assert.rejects(m.add(1, 2, { signal: custom.signal }), (err) => err === reason);
  });

  it("rejects queued calls with their reason and never runs them", () => {
    const addon = pathToFileURL(join(dir, "index.mjs")).href;
    const ready = nextPath("queued-ready");
    const cleaned = nextPath("queued-cleaned");
    const marker = nextPath("queued-marker");
    const script = `
      import assert from "node:assert/strict";
      import { existsSync } from "node:fs";
      import * as m from ${JSON.stringify(addon)};
      const waitFor = async (path) => {
        for (let i = 0; i < 10000; i++) {
          if (existsSync(path)) return;
          await new Promise((done) => setImmediate(done));
        }
        throw new Error("ready file missing");
      };
      const first = new AbortController();
      const running = m.serveOnce(${JSON.stringify(ready)}, ${JSON.stringify(cleaned)}, { signal: first.signal });
      await waitFor(${JSON.stringify(ready)});
      const queuedController = new AbortController();
      const reason = { queued: true };
      const queued = m.mark(${JSON.stringify(marker)}, 3, { signal: queuedController.signal });
      queuedController.abort(reason);
      await assert.rejects(queued, (err) => err === reason);
      assert.equal(existsSync(${JSON.stringify(marker)}), false);
      first.abort();
      await assert.rejects(running, { name: "AbortError" });
      console.log("queued ok");
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir, encoding: "utf8", timeout: 15000,
      env: { ...process.env, UV_THREADPOOL_SIZE: "1" },
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /queued ok/);
  });

  it("stops a running accept and runs defers with default and custom reasons", async () => {
    for (const custom of [undefined, { why: "custom" }]) {
      const ready = nextPath("ready");
      const cleaned = nextPath("cleaned");
      const c = new AbortController();
      const p = m.serveOnce(ready, cleaned, { signal: c.signal });
      await waitForFile(ready);
      if (custom === undefined) c.abort();
      else c.abort(custom);
      await assert.rejects(p, (err) => (custom === undefined ? err.name === "AbortError" : err === custom));
      await waitForFile(cleaned);
    }
  });

  it("lets a CPU loop stop through the scope token", async () => {
    const ready = nextPath("crunch-ready");
    const stopped = nextPath("crunch-stopped");
    const c = new AbortController();
    const p = m.crunch(ready, stopped, { signal: c.signal });
    await waitForFile(ready);
    c.abort();
    await assert.rejects(p, { name: "AbortError" });
    assert.equal(existsSync(stopped), true);
  });

  it("keeps the last optional Blood parameter separate from options", async () => {
    assert.equal(await m.maybe(5), 5);
    assert.equal(await m.maybe(5, 3), 8);
    assert.equal(await m.maybe(5, undefined, { signal: new AbortController().signal }), 5);
    assert.equal(await m.maybe(5, 3, { signal: new AbortController().signal }), 8);
    const c = new AbortController();
    const reason = new Error("no");
    c.abort(reason);
    await assert.rejects(m.maybe(5, 3, { signal: c.signal }), (err) => err === reason);
    const dts = readFileSync(join(dir, "index.d.mts"), "utf8");
    assert.match(dts, /maybe\(a: number, tag\?: number, options\?: \{ signal\?: AbortSignal \}\): Promise<number>;/);
  });

  it("ignores non-object options and validates the signal", async () => {
    for (const extra of [5, "x", null, [], () => {}]) assert.equal(await m.add(1, 2, extra), 3);
    assert.deepEqual(await Promise.all([1, 2].map(m.one)), [1, 2]);
    await assert.rejects(m.add(1, 2, { signal: 5 }), { name: "TypeError", message: "options.signal: expected AbortSignal, got number" });
    await assert.rejects(m.add(1, 2, { signal: {} }), { name: "TypeError", message: "options.signal: expected AbortSignal" });
  });

  it("ignores a listener that a signal keeps after its call settles", async () => {
    let stale;
    const keeps = { aborted: false, addEventListener: (_, f) => { stale = f; }, removeEventListener() {} };
    assert.equal(await m.add(1, 1, { signal: keeps }), 2);
    const next = m.add(2, 2, { signal: new AbortController().signal });
    stale();
    assert.equal(await next, 4);
  });

  it("removes the abort listener when a call settles", async () => {
    const c = new AbortController();
    let added = 0;
    let removed = 0;
    const originalAdd = c.signal.addEventListener.bind(c.signal);
    const originalRemove = c.signal.removeEventListener.bind(c.signal);
    c.signal.addEventListener = (...args) => { added += 1; return originalAdd(...args); };
    c.signal.removeEventListener = (...args) => { removed += 1; return originalRemove(...args); };
    assert.equal(await m.add(2, 3, { signal: c.signal }), 5);
    assert.equal(added, 1);
    assert.equal(removed, 1);
    c.abort();
    await new Promise((done) => setImmediate(done));
    assert.equal(added, 1);
    assert.equal(removed, 1);
  });

  it("rejects Blood traps in Async with a signal", async () => {
    await assert.rejects(m.asyncTrap(255, { signal: new AbortController().signal }), {
      code: "ERR_BLOOD_TRAP", message: /integer_overflow/,
    });
    assert.equal(await m.add(1, 2), 3);
  });
});
