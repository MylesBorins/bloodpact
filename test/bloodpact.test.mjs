import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { describe, it } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    const libSrc = readFileSync(join(ROOT, "pkg", "core", "lib.blood"), "utf8");
    const exports = core.scanExports(libSrc);
    assert.ok(Array.isArray(exports));
    assert.ok(exports.includes("ping"));
    assert.ok(exports.includes("parseManifest"));
    assert.ok(exports.includes("scanExports"));
    assert.ok(exports.includes("generateEsmWrapper"));
    assert.ok(exports.includes("generateDts"));
  });

  it("generates ESM wrapper and TypeScript declarations", () => {
    const mjs = core.generateEsmWrapper("./core.node", ["ping", "parseManifest"]);
    assert.match(mjs, /createRequire\(import\.meta\.url\)\("\.\/core\.node"\)/);
    assert.match(mjs, /export const \{ ping, parseManifest \} = addon;/);
    assert.match(mjs, /export default addon;/);

    const dts = core.generateDts(["ping", "parseManifest"]);
    assert.match(dts, /export declare function ping\(/);
    assert.match(dts, /export declare function parseManifest\(/);
  });

  it("generates platform-aware loader, platform package.json, and CI/Release workflows", () => {
    const loader = core.generatePlatformLoader("demo", "@acme/demo", ["greet", "add"]);
    assert.match(loader, /darwin-arm64/);
    assert.match(loader, /@acme\/demo-\$\{triple\}/);
    assert.match(loader, /export const \{ greet, add \} = addon;/);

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
  });
});

describe("bloodpact CLI end-to-end", () => {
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
