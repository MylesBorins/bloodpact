import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ROOT } from "../fixtures/addon.mjs";

const core = createRequire(import.meta.url)("../.bloodpact/core.node");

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

    assert.equal(macPkg.license, "MIT");
    const unlicensed = core.generatePlatformPkgJson({
      pkgName: "demo-darwin-arm64", version: "1.2.3", binaryFile: "demo.node", triple: "darwin-arm64", license: "", repoUrl: "",
    });
    assert.ok(!("license" in JSON.parse(unlicensed)));

    assert.match(core.generateCiYml(["linux-arm64-gnu", "darwin-arm64"]), /os: \[ubuntu-24\.04-arm, macos-15\]\n/);
    const release = core.generateReleaseYml("demo", ["linux-arm64-gnu"]);
    assert.match(release, /include:\n +- os: ubuntu-24\.04-arm\n +target: linux-arm64-gnu\n\n/);
    assert.match(release, /npx bloodpact prepublish --artifacts artifacts/);
    assert.throws(() => core.generateReleaseYml("demo", ["win32-x64"]), /Unsupported target triple 'win32-x64'/);
    assert.throws(() => core.generateCiYml([]), /targets. in package\.json is empty/);
  });
});
