#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, platform } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_VERSION = JSON.parse(readFileSync(join(CLI_ROOT, "package.json"), "utf8")).version;

const MIN_BLOOD = [0, 0, 26];
let bloodBin;

function findBloodBin() {
  if (bloodBin) return bloodBin;
  const envBin = process.env.BLOOD_BIN;
  const homeBin = join(homedir(), ".blood", "bin", "blood");
  const bin = envBin && existsSync(envBin) ? envBin : existsSync(homeBin) ? homeBin : "blood";
  const res = spawnSync(bin, ["--version"], { encoding: "utf8" });
  if (res.error) {
    throw new Error(`Could not run '${bin}': ${res.error.message}. Install Blood from https://blood-lang.org or set BLOOD_BIN.`);
  }
  const version = /^blood (\d+)\.(\d+)\.(\d+)/.exec(res.stdout)?.slice(1).map(Number);
  // An unreleased build may print something else; let the compiler decide.
  const diff = version?.map((n, i) => n - MIN_BLOOD[i]).find((n) => n !== 0) ?? 0;
  if (diff < 0) {
    throw new Error(`bloodpact needs Blood ${MIN_BLOOD.join(".")} or newer, but '${bin}' is ${version.join(".")}`);
  }
  return (bloodBin = bin);
}

function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (res.error) {
    throw new Error(`Failed to run '${cmd}': ${res.error.message}`);
  }
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

/** Creates `package.lock` on first use, since Blood refuses external dependencies without one. */
function ensureLock(cwd) {
  if (existsSync(join(cwd, "package.blood")) && !existsSync(join(cwd, "package.lock"))) {
    run(findBloodBin(), ["pkg", "lock"], cwd);
  }
}

/**
 * The single bootstrap build primitive: compiles a Blood package to a staticlib
 * and links it into a native `.node` addon using the platform C linker.
 */
export function compileAddon({ cwd, pkgName, outPath, dev = false }) {
  const blood = findBloodBin();
  const buildDir = join(cwd, ".bloodpact");
  mkdirSync(buildDir, { recursive: true });
  mkdirSync(dirname(outPath), { recursive: true });

  const archivePath = join(buildDir, `lib${pkgName}.a`);
  const buildArgs = ["build", pkgName, "--emit", "staticlib", "-o", archivePath];
  if (dev) buildArgs.push("--dev");
  run(blood, buildArgs, cwd);

  const cc = process.env.BLOOD_CC || "cc";
  const os = platform();
  let linkArgs;
  if (os === "darwin") {
    linkArgs = ["-shared", "-Wl,-undefined,dynamic_lookup", `-Wl,-force_load,${archivePath}`, "-o", outPath];
  } else if (os === "linux") {
    // Blood registers a thread-exit destructor, so the addon must stay mapped after Node closes it
    // with a Worker: threads that ran Blood code may exit later.
    linkArgs = ["-shared", "-Wl,-z,nodelete", "-Wl,--whole-archive", archivePath, "-Wl,--no-whole-archive", "-o", outPath];
  } else {
    throw new Error(`Unsupported platform '${os}' (macOS and Linux are supported in v0.1)`);
  }
  run(cc, linkArgs, cwd);
  return outPath;
}

function newestMtimeMs(dir) {
  let max = 0;
  if (!existsSync(dir)) return 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      max = Math.max(max, newestMtimeMs(full));
    } else if (entry.name.endsWith(".blood") || entry.name.endsWith(".c")) {
      max = Math.max(max, statSync(full).mtimeMs);
    }
  }
  return max;
}

/**
 * Self-bootstraps `core.node` on first run (or when Blood sources change)
 * and loads it with `require`, which supports `.node` files on every Node version.
 */
async function loadCore() {
  const coreNode = join(CLI_ROOT, ".bloodpact", "core.node");
  const srcMtime = Math.max(
    newestMtimeMs(join(CLI_ROOT, "pkg", "bloodpact")),
    newestMtimeMs(join(CLI_ROOT, "pkg", "core")),
  );
  const needsBuild = !existsSync(coreNode) || statSync(coreNode).mtimeMs < srcMtime;
  if (needsBuild) {
    console.error("[bloodpact] bootstrapping self-hosted core.node...");
    compileAddon({ cwd: CLI_ROOT, pkgName: "core", outPath: coreNode, dev: false });
  }
  return require(coreNode);
}

const DEFAULT_TARGETS = ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"];

function currentTriple() {
  const { platform: os, arch } = process;
  if (os === "darwin" && arch === "arm64") return "darwin-arm64";
  if (os === "linux" && (arch === "x64" || arch === "arm64")) {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    if (glibc) return `linux-${arch}-gnu`;
  }
  throw new Error(`Unsupported host target '${os}-${arch}' (supported: ${DEFAULT_TARGETS.join(", ")})`);
}

function readPackageJson(cwd) {
  const p = join(cwd, "package.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

function parseFlags(argv) {
  const flags = {
    dev: false,
    esm: false,
    targetName: false,
    ciOnly: false,
    pkg: null,
    out: null,
    name: null,
    local: null,
    artifacts: null,
    positional: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dev") flags.dev = true;
    else if (arg === "--release") flags.dev = false;
    else if (arg === "--esm") flags.esm = true;
    else if (arg === "--target-name") flags.targetName = true;
    else if (arg === "--ci-only") flags.ciOnly = true;
    else if (arg === "--pkg" && argv[i + 1]) flags.pkg = argv[++i];
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg === "--name" && argv[i + 1]) flags.name = argv[++i];
    else if (arg === "--local" && argv[i + 1]) flags.local = argv[++i];
    else if (arg === "--artifacts" && argv[i + 1]) flags.artifacts = argv[++i];
    else if (!arg.startsWith("-")) flags.positional.push(arg);
  }
  return flags;
}

async function cmdNew(argv) {
  const flags = parseFlags(argv);
  const targetArg = flags.positional[0];
  if (!targetArg) {
    throw new Error("Usage: bloodpact new <dir> [--name <pkg>] [--local <path-to-bloodpact>]");
  }
  const targetDir = resolve(process.cwd(), targetArg);
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    throw new Error(`Target directory '${targetArg}' already exists and is not empty`);
  }
  const rawName = flags.name ?? basename(targetDir);
  const pkgName = rawName.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^[^a-zA-Z_]/, "_$&");

  let depLine;
  if (flags.local) {
    const vendorDest = join(targetDir, "vendor", "bloodpact");
    mkdirSync(join(targetDir, "vendor"), { recursive: true });
    cpSync(resolve(flags.local), vendorDest, { recursive: true });
    writeFileSync(
      join(targetDir, "workspace.blood"),
      `Workspace {\n    members: [".", "vendor/bloodpact"]\n}\n`,
    );
    depLine = `Dep { name: "bloodpact", source: .Path { path: "vendor/bloodpact" }, allow_ffi: true }`;
  } else {
    depLine = `Dep { name: "bloodpact", source: .Git { url: "https://github.com/MylesBorins/bloodpact.git", tag: "v${CLI_VERSION}", path: "pkg/bloodpact" }, allow_ffi: true }`;
  }

  mkdirSync(join(targetDir, "test"), { recursive: true });

  writeFileSync(
    join(targetDir, "package.blood"),
    `Package {
    name: "${pkgName}"
    version: "0.1.0"
    deps: [
        ${depLine}
    ]
    ffi: Ffi {
        symbols: ["napi_*", "bloodpact_*"]
    }
}
`,
  );

  writeFileSync(
    join(targetDir, "lib.blood"),
    `namespace ${pkgName}

priv fn format_greeting(name: str) -> str {
    "Hello from Blood, $name!"
}

@derive(bloodpact.Api)
pub service Addon {
    /// Greets someone by name.
    fn greet(name: str) -> str
    fn add(a: i32, b: i32) -> i32
}

pub layer Addon.Live: Addon {
    fn greet(name: str) -> str { format_greeting(name) }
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

test "formats greeting" {
    assert format_greeting("world") == "Hello from Blood, world!"
}
`,
  );

  writeFileSync(
    join(targetDir, "package.json"),
    `${JSON.stringify(
      {
        name: rawName,
        version: "0.1.0",
        type: "module",
        main: "./index.mjs",
        types: "./index.d.ts",
        scripts: {
          build: "bloodpact build --esm",
          check: "bloodpact check",
          test: "bloodpact test",
          clean: "bloodpact clean",
        },
        devDependencies: {
          bloodpact: `^${CLI_VERSION}`,
        },
      },
      null,
      2,
    )}\n`,
  );

  writeFileSync(
    join(targetDir, "test", "index.test.mjs"),
    `import assert from "node:assert/strict";
import { it } from "node:test";
import { greet, add } from "../index.mjs";

it("greets from Blood", () => {
  assert.equal(greet("Node"), "Hello from Blood, Node!");
});

it("adds integers in Blood", () => {
  assert.equal(add(20, 22), 42);
});
`,
  );

  writeFileSync(join(targetDir, ".gitignore"), ".bloodpact/\n*.node\n*.a\nindex.mjs\nindex.d.ts\nnode_modules/\n");

  console.log(`ok: created bloodpact addon '${pkgName}' in ${targetArg}`);
  console.log(`\nNext steps:\n  cd ${targetArg}\n  bloodpact build --esm\n  bloodpact test`);
}

async function cmdBuild(argv) {
  const cwd = process.cwd();
  const flags = parseFlags(argv);
  const core = await loadCore();

  let pkgName = flags.pkg;
  if (!pkgName) {
    const manifestPath = join(cwd, "package.blood");
    if (!existsSync(manifestPath)) {
      throw new Error("No package.blood found in current directory (pass --pkg <name> in a workspace)");
    }
    const manifest = core.parseManifest(readFileSync(manifestPath, "utf8"));
    if (!manifest.name) {
      throw new Error("Could not find package name in package.blood");
    }
    pkgName = manifest.name;
  }

  const pkgJson = readPackageJson(cwd);
  const bpCfg = pkgJson?.bloodpact ?? {};
  const binaryName = bpCfg.binaryName ?? pkgName;
  const defaultOut = flags.targetName ? `./${binaryName}.${currentTriple()}.node` : `./${binaryName}.node`;
  const outPath = resolve(cwd, flags.out ?? defaultOut);
  ensureLock(cwd);
  compileAddon({ cwd, pkgName, outPath, dev: flags.dev });
  console.log(`ok: built ${relative(cwd, outPath) || outPath}`);

  if (flags.esm) {
    const libCandidates = [
      join(cwd, "lib.blood"),
      join(cwd, "src", "lib.blood"),
      join(cwd, "pkg", pkgName, "lib.blood"),
    ];
    const libPath = libCandidates.find((p) => existsSync(p));
    if (libPath) {
      // Addons built with `@derive(bloodpact.Api)` describe their own exports and types.
      const typed = require(outPath).__bloodpact;
      const exports = typed?.exports ?? core.scanExports(readFileSync(libPath, "utf8"));
      const outDir = dirname(outPath);
      const usePlatformLoader = Boolean(flags.targetName || bpCfg.packagePrefix || bpCfg.targets);
      if (usePlatformLoader) {
        const pkgPrefix = bpCfg.packagePrefix ?? pkgJson?.name ?? binaryName;
        writeFileSync(join(outDir, "index.mjs"), core.generatePlatformLoader(binaryName, pkgPrefix, exports));
      } else {
        const relAddon = `./${relative(outDir, outPath)}`;
        writeFileSync(join(outDir, "index.mjs"), core.generateEsmWrapper(relAddon, exports));
      }
      writeFileSync(join(outDir, "index.d.ts"), typed?.dts ?? core.generateDts(exports));
      console.log(`ok: generated index.mjs and index.d.ts (${exports.length} exports)`);
    }
  }
}

async function cmdPrepublish(argv) {
  const cwd = process.cwd();
  const flags = parseFlags(argv);
  const core = await loadCore();

  const pkgJsonPath = join(cwd, "package.json");
  const pkgJson = readPackageJson(cwd);
  if (!pkgJson) {
    throw new Error("No package.json found in current directory");
  }

  let pkgName = pkgJson.bloodpact?.binaryName;
  if (!pkgName && existsSync(join(cwd, "package.blood"))) {
    pkgName = core.parseManifest(readFileSync(join(cwd, "package.blood"), "utf8")).name;
  }
  const binaryName = pkgName || pkgJson.name.replace(/^@[^/]+\//, "");
  const pkgPrefix = pkgJson.bloodpact?.packagePrefix ?? pkgJson.name;
  const targets = pkgJson.bloodpact?.targets ?? DEFAULT_TARGETS;
  const version = pkgJson.version;
  const license = pkgJson.license ?? "Apache-2.0";
  const repoUrl = typeof pkgJson.repository === "string" ? pkgJson.repository : (pkgJson.repository?.url ?? "");
  const artifactsDir = flags.artifacts ? resolve(cwd, flags.artifacts) : null;

  const optDeps = { ...(pkgJson.optionalDependencies ?? {}) };
  let copiedCount = 0;

  for (const triple of targets) {
    const targetPkgName = `${pkgPrefix}-${triple}`;
    const binaryFile = `${binaryName}.${triple}.node`;
    const targetDir = join(cwd, "npm", triple);
    mkdirSync(targetDir, { recursive: true });

    const manifest = core.generatePlatformPkgJson(targetPkgName, version, binaryFile, triple, license, repoUrl);
    writeFileSync(join(targetDir, "package.json"), manifest);

    const licensePath = join(cwd, "LICENSE");
    if (existsSync(licensePath)) {
      copyFileSync(licensePath, join(targetDir, "LICENSE"));
    }

    const candidates = [
      ...(artifactsDir ? [join(artifactsDir, binaryFile), join(artifactsDir, `addon-${triple}`, binaryFile)] : []),
      join(cwd, binaryFile),
    ];
    const found = candidates.find((p) => existsSync(p));
    if (found) {
      copyFileSync(found, join(targetDir, binaryFile));
      copiedCount++;
    }

    optDeps[targetPkgName] = version;
  }

  pkgJson.optionalDependencies = optDeps;
  writeFileSync(pkgJsonPath, `${JSON.stringify(pkgJson, null, 2)}\n`);
  console.log(`ok: prepared ${targets.length} platform package(s) in npm/ (${copiedCount} binary artifact(s) copied)`);
  console.log("note: optionalDependencies were stamped into package.json for publish; do not commit this change to git.");
}

function npmQuery(args) {
  return spawnSync("npm", args, { encoding: "utf8" });
}

async function cmdBootstrapNpm(argv) {
  const cwd = process.cwd();
  const dryRun = argv.includes("--dry-run");
  const core = await loadCore();

  const pkgJson = readPackageJson(cwd);
  if (!pkgJson) {
    throw new Error("No package.json found in current directory");
  }

  let binaryName = pkgJson.bloodpact?.binaryName;
  if (!binaryName && existsSync(join(cwd, "package.blood"))) {
    binaryName = core.parseManifest(readFileSync(join(cwd, "package.blood"), "utf8")).name;
  }
  binaryName = binaryName || pkgJson.name.replace(/^@[^/]+\//, "");
  const pkgPrefix = pkgJson.bloodpact?.packagePrefix ?? pkgJson.name;
  const targets = pkgJson.bloodpact?.targets ?? DEFAULT_TARGETS;
  const license = pkgJson.license ?? "Apache-2.0";
  const repoUrl = typeof pkgJson.repository === "string" ? pkgJson.repository : (pkgJson.repository?.url ?? "");

  const bootstrapVersion = "0.0.0-bootstrap";
  const bootstrapRoot = join(cwd, ".bloodpact", "bootstrap-npm");
  rmSync(bootstrapRoot, { recursive: true, force: true });

  // Always check and publish the root package FIRST, before any platform packages.
  const allPackages = [
    { name: pkgJson.name, triple: null },
    ...targets.map((triple) => ({ name: `${pkgPrefix}-${triple}`, triple })),
  ];

  // Preflight: verify npm login and ensure no package is already owned by someone else
  // before publishing anything.
  const alreadyOwned = new Set();
  if (!dryRun) {
    const who = npmQuery(["whoami"]);
    if (who.status !== 0 || !who.stdout.trim()) {
      throw new Error("Not logged in to npm. Run 'npm login' first.");
    }
    const me = who.stdout.trim();
    for (const entry of allPackages) {
      const view = npmQuery(["view", entry.name, "version"]);
      if (view.status === 0) {
        const owners = npmQuery(["owner", "ls", entry.name]);
        const ownerNames = (owners.stdout || "")
          .split("\n")
          .map((line) => line.trim().split(/\s+/)[0])
          .filter(Boolean);
        if (!ownerNames.includes(me)) {
          throw new Error(
            `Package '${entry.name}' already exists on npm and is not owned by '${me}'. Choose a different package name before bootstrapping.`,
          );
        }
        alreadyOwned.add(entry.name);
      }
    }
  }

  for (const entry of allPackages) {
    if (!dryRun && alreadyOwned.has(entry.name)) {
      console.log(`skip: ${entry.name} already exists on npm (owned by you)`);
      continue;
    }
    const dir = join(bootstrapRoot, entry.triple ?? "_root");
    mkdirSync(dir, { recursive: true });
    let manifest;
    if (entry.triple) {
      const raw = JSON.parse(
        core.generatePlatformPkgJson(entry.name, bootstrapVersion, `${binaryName}.${entry.triple}.node`, entry.triple, license, repoUrl),
      );
      raw.files = [];
      delete raw.main;
      manifest = `${JSON.stringify(raw, null, 2)}\n`;
    } else {
      const rootManifest = {
        name: pkgJson.name,
        version: bootstrapVersion,
        description: pkgJson.description ?? "",
        license,
        files: [],
        ...(repoUrl ? { repository: { type: "git", url: repoUrl } } : {}),
      };
      manifest = `${JSON.stringify(rootManifest, null, 2)}\n`;
    }
    writeFileSync(join(dir, "package.json"), manifest);
    if (dryRun) {
      console.log(`[dry-run] would publish ${entry.name}@${bootstrapVersion} from ${relative(cwd, dir)}`);
    } else {
      run("npm", ["publish", "--access", "public", "--tag", "bootstrap"], dir);
      console.log(`ok: published ${entry.name}@${bootstrapVersion}`);
    }
  }

  console.log("\nNext: configure npm Trusted Publishing (OIDC) for release.yml on each package:");
  for (const entry of allPackages) {
    console.log(`  https://www.npmjs.com/package/${entry.name}/access`);
  }
}

async function cmdInitCi(argv) {
  const cwd = process.cwd();
  const flags = parseFlags(argv);
  const core = await loadCore();

  const pkgJson = readPackageJson(cwd);
  let binaryName = pkgJson?.bloodpact?.binaryName;
  if (!binaryName && existsSync(join(cwd, "package.blood"))) {
    binaryName = core.parseManifest(readFileSync(join(cwd, "package.blood"), "utf8")).name;
  }
  binaryName = binaryName || "addon";

  const wfDir = join(cwd, ".github", "workflows");
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(join(wfDir, "ci.yml"), core.generateCiYml());
  console.log("ok: wrote .github/workflows/ci.yml");

  if (!flags.ciOnly) {
    writeFileSync(join(wfDir, "release.yml"), core.generateReleaseYml(binaryName));
    console.log("ok: wrote .github/workflows/release.yml");
  }
}

async function cmdCheck() {
  const cwd = process.cwd();
  ensureLock(cwd);
  run(findBloodBin(), ["check"], cwd);
}

async function cmdTest() {
  const cwd = process.cwd();
  ensureLock(cwd);
  // Pure Blood unit tests run on Blood's VM engine since N-API symbols only exist inside Node.
  run(findBloodBin(), ["test", "--engine", "vm"], cwd);
  await loadCore();
  if (existsSync(join(cwd, "test"))) {
    run(process.execPath, ["--test"], cwd);
  }
}

async function cmdClean() {
  const cwd = process.cwd();
  const buildDir = join(cwd, ".bloodpact");
  if (existsSync(buildDir)) {
    rmSync(buildDir, { recursive: true, force: true });
    console.log("ok: removed .bloodpact/");
  }
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === "new") await cmdNew(rest);
  else if (cmd === "build") await cmdBuild(rest);
  else if (cmd === "prepublish") await cmdPrepublish(rest);
  else if (cmd === "bootstrap-npm") await cmdBootstrapNpm(rest);
  else if (cmd === "init-ci") await cmdInitCi(rest);
  else if (cmd === "check") await cmdCheck();
  else if (cmd === "test") await cmdTest();
  else if (cmd === "clean") await cmdClean();
  else {
    console.log("Usage: bloodpact <new|build|prepublish|bootstrap-npm|init-ci|check|test|clean> [options]");
    process.exit(cmd ? 1 : 0);
  }
} catch (err) {
  console.error(`bloodpact error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
