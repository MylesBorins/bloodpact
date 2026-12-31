import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CLI, ROOT, runIn } from "../fixtures/addon.mjs";

const core = createRequire(import.meta.url)("../.bloodpact/core.node");

/** Runs the Blood that the CLI would find. */
function runBlood(...args) {
  const homeBin = join(homedir(), ".blood", "bin", "blood");
  const bin = process.env.BLOOD_BIN ?? (existsSync(homeBin) ? homeBin : "blood");
  return spawnSync(bin, args, { encoding: "utf8" }).stdout;
}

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
      const [, oldest] = /needs Blood (\S+) or newer, but '.*' is 0\.0\.23/.exec(res.stderr);
      const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
      assert.ok(ci.includes(`blood: "${oldest}"`), `CI does not test Blood ${oldest}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses a library from another release line", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-library-"));
    try {
      // Nothing is downloaded or compiled: this Blood only prints its version.
      const fake = join(tmp, "blood");
      writeFileSync(fake, "#!/bin/sh\n[ \"$1\" = --version ] && echo 'blood 99.0.0'\n[ \"$1\" != map ]\n", { mode: 0o755 });
      writeFileSync(join(tmp, "package.blood"), 'Package {\n    name: "demo"\n}\n');
      const build = (tag) => {
        writeFileSync(join(tmp, "package.lock"), `LockedDep {\n  name: "bloodpact"\n  ref: "refs/tags/${tag}"\n}\n`);
        return spawnSync(process.execPath, [CLI, "build"], { cwd: tmp, encoding: "utf8", env: { ...process.env, BLOOD_BIN: fake } }).stderr;
      };
      const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
      assert.match(build("v0.1.0"), /package\.lock has library v0\.1\.0\. Set the tag in package\.blood/);
      assert.doesNotMatch(build(`v${version}`), /package\.lock has library/);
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

  it("releases a package that loads when installed", () => {
    const tmp = mkdtempSync(join(tmpdir(), "bloodpact-release-"));
    const [dir, checkout, user] = ["demo", "checkout", "user"].map((name) => join(tmp, name));
    const target = process.platform === "darwin" ? "darwin-arm64" : `linux-${process.arch}-gnu`;
    const run = (cwd, command, ...args) => {
      const res = spawnSync(command, args, { cwd, encoding: "utf8" });
      assert.equal(res.status, 0, res.stdout + res.stderr);
      return res.stdout;
    };
    try {
      runIn(ROOT, CLI, "new", dir, "--local", join(ROOT, "pkg", "bloodpact"));
      const config = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      writeFileSync(join(dir, "package.json"), JSON.stringify({ ...config, bloodpact: { targets: [target] } }));
      run(dir, "git", "init", "-q");
      assert.match(runIn(dir, CLI, "init-ci"), /note: npm needs `repository`/);
      run(dir, "git", "remote", "add", "origin", "git@github.com:acme/demo.git");
      runIn(dir, CLI, "init-ci");
      runIn(dir, CLI, "build", "--target-name");

      // The publish job starts from what git tracks.
      run(dir, "git", "add", "-A");
      run(dir, "git", "checkout-index", "-a", `--prefix=${checkout}/`);
      assert.ok(!existsSync(join(checkout, "index.mjs")));
      const prepublish = () =>
        spawnSync(process.execPath, [CLI, "prepublish", "--artifacts", "artifacts"], { cwd: checkout, encoding: "utf8" });
      assert.match(prepublish().stderr, /index\.mjs and index\.d\.mts not found/);

      // It also gets the files that the build job uploads, in one directory per target.
      const workflow = readFileSync(join(dir, ".github", "workflows", "release.yml"), "utf8");
      assert.doesNotMatch(workflow, /merge-multiple/);
      assert.deepEqual([...workflow.matchAll(/target: (\S+)\n/g)].map((m) => m[1]), [target]);
      const [, paths] = /upload-artifact@[^]*?path: \|\n((?: {12}\S.*\n)+)/.exec(workflow);
      const artifacts = join(checkout, "artifacts", `addon-${target}`);
      mkdirSync(artifacts, { recursive: true });
      for (const path of paths.trim().split(/\s*\n\s*/)) {
        const file = path.replace("${{ matrix.target }}", target);
        cpSync(join(dir, file), join(artifacts, file));
      }

      const manifest = join(checkout, "package.json");
      const original = readFileSync(manifest, "utf8");
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), files: ["index.mjs"] }));
      assert.match(prepublish().stderr, /npm would leave out index\.d\.mts\. Add it to "files"/);
      writeFileSync(manifest, original);

      const loader = join(artifacts, "index.mjs");
      const platformLoader = readFileSync(loader, "utf8");
      writeFileSync(loader, core.generateEsmWrapper("./demo.node", ["greet"]));
      assert.match(prepublish().stderr, /index\.mjs does not load the 'demo-<target>' packages/);
      writeFileSync(loader, platformLoader);

      const binary = `demo.${target}.node`;
      renameSync(join(artifacts, binary), join(tmp, binary));
      assert.ok(prepublish().stderr.includes(`${binary} not found`));
      assert.equal(readFileSync(manifest, "utf8"), original);
      renameSync(join(tmp, binary), join(artifacts, binary));

      const res = prepublish();
      assert.equal(res.status, 0, res.stderr);

      for (const path of [manifest, join(checkout, "npm", target, "package.json")]) {
        assert.equal(JSON.parse(readFileSync(path, "utf8")).repository.url, "git+https://github.com/acme/demo.git");
      }

      for (const [name, source] of [["demo", checkout], [`demo-${target}`, join(checkout, "npm", target)]]) {
        const installed = join(user, "node_modules", name);
        mkdirSync(installed, { recursive: true });
        run(source, "npm", "pack", "--pack-destination", user);
        run(user, "tar", "xzf", `${name}-0.1.0.tgz`, "-C", installed, "--strip-components=1");
      }
      assert.ok(existsSync(join(user, "node_modules", "demo", "index.d.mts")));
      const script = 'import { greet } from "demo"; console.log(greet("npm"));';
      assert.equal(runIn(user, "--input-type=module", "-e", script), "Hello from Blood, npm!\n");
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

      const currentTarget =
        process.platform === "darwin" ? "darwin-arm64" : `linux-${process.arch}-gnu`;
      for (const target of ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"]) {
        if (target !== currentTarget) writeFileSync(join(demoDir, `dist_addon.${target}.node`), "stand-in");
      }
      const r4 = spawnSync(process.execPath, [cli, "prepublish"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r4.status, 0, r4.stderr);

      const rootPkg = JSON.parse(readFileSync(join(demoDir, "package.json"), "utf8"));
      assert.equal(rootPkg.optionalDependencies["dist-addon-darwin-arm64"], "0.1.0");
      assert.equal(rootPkg.optionalDependencies["dist-addon-linux-x64-gnu"], "0.1.0");
      assert.equal(rootPkg.optionalDependencies["dist-addon-linux-arm64-gnu"], "0.1.0");

      assert.ok(existsSync(join(demoDir, "npm", currentTarget, `dist_addon.${currentTarget}.node`)));
      assert.ok(existsSync(join(demoDir, "npm", currentTarget, "package.json")));

      const r5 = spawnSync(process.execPath, [cli, "init-ci"], { cwd: demoDir, encoding: "utf8" });
      assert.equal(r5.status, 0, r5.stderr);
      const installed = /^blood (\d+\.\d+\.\d+)/.exec(runBlood("--version"))[1];
      for (const name of ["ci.yml", "release.yml"]) {
        const workflow = readFileSync(join(demoDir, ".github", "workflows", name), "utf8");
        assert.ok(workflow.includes(`\nenv:\n  BLOOD_VERSION: "${installed}"`), workflow);
      }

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
