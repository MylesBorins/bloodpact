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
let bloodVersion; // Undefined for a build that does not print a version.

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
  bloodVersion = version?.join(".");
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

/**
 * Creates `package.lock` on first use, since Blood refuses external dependencies without one.
 * Otherwise downloads the packages it locks, which `blood map` does not do.
 */
function ensurePackages(cwd) {
  if (!existsSync(join(cwd, "package.blood"))) return;
  const locked = existsSync(join(cwd, "package.lock"));
  run(findBloodBin(), ["pkg", locked ? "fetch" : "lock"], cwd);
}

/** Refuses to build with a library from another release line, since the CLI generates code that calls it. */
function checkLibraryVersion(cwd, core) {
  const lock = join(cwd, "package.lock");
  const tag = existsSync(lock) ? core.lockedTag(readFileSync(lock, "utf8"), "bloodpact") : null;
  const library = /^v(\d+\.\d+\.\d+)/.exec(tag ?? "")?.[1];
  if (!library) return; // A local copy or a branch.
  // As with npm's `^`, a minor release can break while the major version is 0.
  const line = (version) => version.split(".").slice(0, version.startsWith("0.") ? 2 : 1).join(".");
  if (line(library) !== line(CLI_VERSION)) {
    throw new Error(
      `The bloodpact CLI is ${CLI_VERSION}, but package.lock has library ${tag}. Set the tag in package.blood to "v${CLI_VERSION}" and run 'blood pkg update', or run 'npm install -D bloodpact@${library}'`,
    );
  }
}

/** Layers for the host services whose layer is not named `Live`, or needs another. */
const HOST_LAYERS = {
  "bloodpact.Node": ["bloodpact.Live(env)"],
  "std.tasks.Tasks": ["std.tasks.PoolTasks"],
  "std.sys.Env": ["std.sys.SystemEnv"],
  "std.sys.Fs": ["std.sys.SystemFs"],
  "std.sys.Process": ["std.sys.SystemProcess"],
  "std.sys.Signals": ["std.sys.Signals.Live", "std.sys.SystemProcess"],
  "std.sys.Stdio": ["std.sys.SystemStdio"],
};

const ENTRY_FILE = "bloodpact_entry.blood";

/** The layers that exported function `fn` needs, and those that they need in turn. */
function layersFor(fn, sigs, defaultOf) {
  const services = new Set(sigs.filter((s) => s.kind === "service").map((s) => s.name));
  const layers = new Map(sigs.filter((s) => s.kind === "layer").map((s) => [s.name, s.sig]));
  const found = new Set();
  const visit = (need, user) => {
    // Signatures shorten names from an enclosing namespace.
    const resolve = (name, from, known) =>
      from.split(".").map((_, i, parts) => parts.slice(0, parts.length - 1 - i).concat(name).join(".")).find((n) => known.has(n));
    const service = resolve(need, user, services) ?? need;
    if (service.startsWith("std.") || service === "bloodpact.Node") {
      for (const layer of HOST_LAYERS[service] ?? [`${service}.Live`]) found.add(layer);
      return;
    }
    const preferred = defaultOf(service);
    const layer = (preferred && resolve(preferred, service, layers)) ?? `${service}.Live`;
    if (found.has(layer)) return;
    const instead = `Remove it from \`needs\` and choose a layer inside '${fn.name}': \`provide { ... } { ... }\`.`;
    if (!layers.has(layer)) throw new Error(`'${user}' needs '${need}', but there is no layer '${layer}'. ${instead}`);
    if (layers.get(layer).includes(`${layer}(`)) {
      throw new Error(`'${user}' needs '${need}', but its layer '${layer}' takes parameters. ${instead}`);
    }
    found.add(layer);
    for (const next of needsIn(layers.get(layer))) visit(next, layer);
  };
  for (const need of needsIn(fn.sig)) visit(need, fn.name);
  return [...found];
}

/** The layer in a service's `default` clause, which signatures leave out. */
function defaultLayer(blood, cwd, service) {
  const shown = spawnSync(blood, ["show", "--json", service], { cwd, encoding: "utf8" });
  const text = shown.status === 0 ? JSON.parse(shown.stdout).text : "";
  return /^pub (?:shareable )?service \S+ default ([\w.]+)/m.exec(text)?.[1];
}

/** The signatures in package `pkgName`, or in every package including dependencies. */
function readSigs(blood, cwd, pkgName) {
  const args = ["map", "--sig", "--all", "--json", ...(pkgName ? [pkgName] : [])];
  const map = spawnSync(blood, args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  let result = {};
  try {
    result = JSON.parse(map.stdout);
  } catch {}
  if (result.sigs) return result.sigs;
  const reason = result.diagnostics?.join("\n") || result.message || map.stderr || String(map.error ?? map.stdout);
  throw new Error(`Could not read ${pkgName ? `'${pkgName}'` : "the workspace"}:\n${reason.trim()}`);
}

const needsIn = (sig) => /\bneeds \{([^}]*)\}/.exec(sig)?.[1].split(",").map((s) => s.trim()).filter(Boolean) ?? [];

/**
 * Writes the Blood source that Node calls into: one arm per function deriving `bloodpact.Export`
 * or `bloodpact.Async`. Entry points must belong to the addon's own package, so a derive in
 * `bloodpact` cannot supply them. The file exists only while the addon builds.
 */
function writeEntry({ blood, cwd, pkgName }) {
  const sigs = readSigs(blood, cwd, pkgName);
  const fns = new Map(sigs.filter((s) => s.kind === "fn").map((s) => [s.name, s]));
  const exported = sigs.flatMap((s) => /^impl bloodpact\.(?:Export|Async) for (.+)$/.exec(s.sig)?.[1] ?? []);
  if (exported.length === 0) {
    throw new Error(`'${pkgName}' exports nothing. Put @derive(bloodpact.Export) above a pub fn.`);
  }
  for (const name of exported) {
    if (fns.get(name)?.visibility !== "pub") throw new Error(`Exported function '${name}' must be pub`);
  }
  const taken = new Map();
  for (const name of exported) {
    const short = name.slice(name.lastIndexOf(".") + 1).replace(/_+(.)/g, (_, c) => c.toUpperCase());
    if (taken.has(short)) throw new Error(`'${taken.get(short)}' and '${name}' would both export \`${short}\`; rename one`);
    taken.set(short, name);
  }
  const order = (name) => [...fns.keys()].indexOf(name);
  exported.sort((a, b) => order(a) - order(b));

  const needy = exported.some((name) => needsIn(fns.get(name).sig).length > 0);
  const all = needy ? readSigs(blood, cwd) : [];
  const defaults = new Map();
  const defaultOf = (service) => {
    if (!defaults.has(service)) defaults.set(service, defaultLayer(blood, cwd, service));
    return defaults.get(service);
  };
  const asyncExports = new Set(sigs.flatMap((s) => /^impl bloodpact\.Async for (.+)$/.exec(s.sig)?.[1] ?? []));
  const arms = exported.map((name, id) => {
    const provided = new Set(["bloodpact.sys.Napi", ...layersFor(fns.get(name), all, defaultOf)]);
    if (!asyncExports.has(name)) {
      return `        .Some(${id}) => provide { ${[...provided].join(", ")} } { ${name}.node(env, info, ${id}) }`;
    }
    const hasTasks = provided.has("std.tasks.PoolTasks");
    const scoped = `scope {
                    let bp_abort_tok = std.tasks.scope_token()
                    let bp_abort_shared = bloodpact.internal.abort_watch_clone(bloodpact.internal.job_abort_box(info))
                    let bp_abort_watch = bloodpact.internal.abort_shared_share(bp_abort_shared)
                    let bp_abort_watcher = fork {
                        if bloodpact.internal.abort_wait(bp_abort_watch) {
                            std.tasks.CancelToken.cancel(bp_abort_tok)
                        }
                    }
                    let bp_abort_result = ${name}.node(env, info, ${id})
                    bloodpact.internal.abort_complete(bp_abort_shared)
                    let _ = std.tasks.Task.join_ok(move bp_abort_watcher)
                    bloodpact.internal.abort_shared_drop(move bp_abort_watch)
                    bloodpact.internal.abort_shared_drop(move bp_abort_shared)
                    bp_abort_result
                }`;
    const run = hasTasks ? scoped : `provide { std.tasks.PoolTasks } { ${scoped} }`;
    return `        .Some(${id}) => provide { ${[...provided].join(", ")} } {
            if env == 0 && bloodpact.internal.job_abort_box(info) != 0 {
                ${run}
            } else {
                ${name}.node(env, info, ${id})
            }
        }`;
  });
  const source = `// Generated by bloodpact while it builds. Do not edit or commit.
namespace ${pkgName}

@c_fn("bloodpact_dispatch")
pub fn bloodpact_dispatch(env: u64, info: u64) -> u64 {
    let called = provide { bloodpact.sys.Napi } { bloodpact.route(env, info) }
    match called {
${arms.join("\n")}
        _ => 0
    }
}

@export("napi_register_module_v1")
pub fn napi_register_module_v1(env: u64, exports: u64) -> u64 {
    provide { bloodpact.sys.Napi } { bloodpact.register(env, exports, [${exported.map((name) => `${name}.node_op()`).join(", ")}]) }
}
`;
  const dirs = exported.map((name) => dirname(resolve(cwd, fns.get(name).file)));
  const path = join(dirs.sort((a, b) => a.length - b.length)[0], ENTRY_FILE);
  writeFileSync(path, source);
  return path;
}

/**
 * Runs `build` while no other process builds in `cwd`, since builds there share the entry file and
 * `.bloodpact/`. Several addons can also bootstrap the same installed `core.node` at once.
 */
function withBuildLock(cwd, build) {
  const lock = join(cwd, ".bloodpact", "build.lock");
  mkdirSync(dirname(lock), { recursive: true });
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    let owner;
    try {
      owner = Number(readFileSync(lock, "utf8"));
      // An empty file belongs to a process that is still writing its ID.
      if (owner) process.kill(owner, 0);
    } catch (err) {
      // ESRCH: the build that held the lock was killed.
      if (err.code === "ESRCH") rmSync(lock, { force: true });
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  // `run` exits the process when a build fails, and these signals would skip `exit` handlers.
  const unlock = () => rmSync(lock, { force: true });
  const stop = () => process.exit(130);
  process.once("exit", unlock).once("SIGINT", stop).once("SIGTERM", stop);
  try {
    return build();
  } finally {
    unlock();
    process.off("exit", unlock).off("SIGINT", stop).off("SIGTERM", stop);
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
  const entry = writeEntry({ blood, cwd, pkgName });
  // `run` exits the process when the build fails.
  const removeEntry = () => rmSync(entry, { force: true });
  process.once("exit", removeEntry);
  run(blood, buildArgs, cwd);
  removeEntry();
  process.off("exit", removeEntry);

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
  const needsBuild = () => !existsSync(coreNode) || statSync(coreNode).mtimeMs < srcMtime;
  if (needsBuild()) {
    withBuildLock(CLI_ROOT, () => {
      if (!needsBuild()) return;
      console.error("[bloodpact] bootstrapping self-hosted core.node...");
      compileAddon({ cwd: CLI_ROOT, pkgName: "core", outPath: coreNode, dev: false });
    });
  }
  return require(coreNode);
}

const DEFAULT_TARGETS = ["darwin-arm64", "linux-x64-gnu", "linux-arm64-gnu"];
/** What `build` writes next to the addon. The root npm package must contain them. */
const LOADER_FILES = ["index.mjs", "index.d.mts"];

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
    else if (arg === "--target-name") flags.targetName = true;
    else if (arg === "--ci-only") flags.ciOnly = true;
    else if (arg === "--pkg" && argv[i + 1]) flags.pkg = argv[++i];
    else if (arg === "--out" && argv[i + 1]) flags.out = argv[++i];
    else if (arg === "--name" && argv[i + 1]) flags.name = argv[++i];
    else if (arg === "--local" && argv[i + 1]) flags.local = argv[++i];
    else if (arg === "--artifacts" && argv[i + 1]) flags.artifacts = argv[++i];
    else if (arg.startsWith("-")) throw new Error(`Unknown or incomplete option '${arg}'`);
    else flags.positional.push(arg);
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

/// Greets someone by name.
@derive(bloodpact.Export)
pub fn greet(name: str) -> str { "Hello from Blood, $name!" }

@derive(bloodpact.Export)
pub fn add(a: i32, b: i32) -> i32 { a + b }

test "greets by name" {
    assert greet("world") == "Hello from Blood, world!"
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
        types: "./index.d.mts",
        files: LOADER_FILES,
        scripts: {
          build: "bloodpact build",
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

  writeFileSync(join(targetDir, ".gitignore"), `.bloodpact/\n${ENTRY_FILE}\n*.node\n*.a\nindex.mjs\nindex.d.mts\nnode_modules/\n`);

  console.log(`ok: created bloodpact addon '${pkgName}' in ${targetArg}`);
  console.log(`\nNext steps:\n  cd ${targetArg}\n  bloodpact build\n  bloodpact test`);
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
  withBuildLock(cwd, () => {
    ensurePackages(cwd);
    checkLibraryVersion(cwd, core);
    compileAddon({ cwd, pkgName, outPath, dev: flags.dev });
  });
  console.log(`ok: built ${relative(cwd, outPath) || outPath}`);

  // The self-hosted core addon is loaded directly.
  if (pkgName === "core" && cwd === CLI_ROOT) return;
  const { exports, dts } = require(outPath).__bloodpact;
  const outDir = dirname(outPath);
  const loader =
    flags.targetName || bpCfg.packagePrefix || bpCfg.targets
      ? core.generatePlatformLoader(binaryName, bpCfg.packagePrefix ?? pkgJson?.name ?? binaryName, exports)
      : core.generateEsmWrapper(`./${relative(outDir, outPath)}`, exports);
  writeFileSync(join(outDir, "index.mjs"), loader);
  writeFileSync(join(outDir, "index.d.mts"), dts);
  console.log(`ok: generated index.mjs and index.d.mts (${exports.length} exports)`);
}

/** Copies the files that `build` generated from the release artifacts, and checks that npm will publish them. */
function prepareLoader({ cwd, artifactsDir, targets, pkgPrefix }) {
  if (artifactsDir) {
    const dirs = [artifactsDir, ...targets.map((triple) => join(artifactsDir, `addon-${triple}`))];
    for (const file of LOADER_FILES) {
      const found = dirs.map((dir) => join(dir, file)).find((path) => existsSync(path));
      if (found) copyFileSync(found, join(cwd, file));
    }
  }
  const missing = LOADER_FILES.filter((file) => !existsSync(join(cwd, file)));
  if (missing.length > 0) {
    throw new Error(
      `${missing.join(" and ")} not found. Run 'bloodpact build --target-name' first. In CI, run 'bloodpact init-ci' to update release.yml`,
    );
  }
  // A plain `build` writes a loader for the local addon only.
  if (!readFileSync(join(cwd, "index.mjs"), "utf8").includes(`\`${pkgPrefix}-\${triple}\``)) {
    throw new Error(`index.mjs does not load the '${pkgPrefix}-<target>' packages. Run 'bloodpact build --target-name'`);
  }

  const res = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`npm pack failed: ${res.stderr || res.error?.message}`);
  const [pack] = Object.values(JSON.parse(res.stdout));
  const packed = new Set(pack.files.map((file) => file.path));
  const left = LOADER_FILES.filter((file) => !packed.has(file));
  if (left.length > 0) {
    throw new Error(`npm would leave out ${left.join(" and ")}. Add ${left.length > 1 ? "them" : "it"} to "files" in package.json`);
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
  const license = pkgJson.license ?? "";
  const repoUrl = typeof pkgJson.repository === "string" ? pkgJson.repository : (pkgJson.repository?.url ?? "");
  const artifactsDir = flags.artifacts ? resolve(cwd, flags.artifacts) : null;

  prepareLoader({ cwd, artifactsDir, targets, pkgPrefix });

  const optDeps = { ...(pkgJson.optionalDependencies ?? {}) };
  const binaries = targets.map((triple) => {
    const file = `${binaryName}.${triple}.node`;
    const candidates = [
      ...(artifactsDir ? [join(artifactsDir, file), join(artifactsDir, `addon-${triple}`, file)] : []),
      join(cwd, file),
    ];
    return { triple, file, path: candidates.find((path) => existsSync(path)) };
  });
  const missing = binaries.filter((binary) => !binary.path).map((binary) => binary.file);
  if (missing.length > 0) {
    throw new Error(`${missing.join(", ")} not found. Build every target, or remove it from "bloodpact.targets" in package.json`);
  }

  for (const { triple, file: binaryFile, path } of binaries) {
    const targetPkgName = `${pkgPrefix}-${triple}`;
    const targetDir = join(cwd, "npm", triple);
    mkdirSync(targetDir, { recursive: true });

    const manifest = core.generatePlatformPkgJson({ pkgName: targetPkgName, version, binaryFile, triple, license, repoUrl });
    writeFileSync(join(targetDir, "package.json"), manifest);

    const licensePath = join(cwd, "LICENSE");
    if (existsSync(licensePath)) {
      copyFileSync(licensePath, join(targetDir, "LICENSE"));
    }

    copyFileSync(path, join(targetDir, binaryFile));
    optDeps[targetPkgName] = version;
  }

  pkgJson.optionalDependencies = optDeps;
  writeFileSync(pkgJsonPath, `${JSON.stringify(pkgJson, null, 2)}\n`);
  console.log(`ok: prepared ${targets.length} platform package(s) in npm/`);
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
  const license = pkgJson.license ?? "";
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
        core.generatePlatformPkgJson({
          pkgName: entry.name,
          version: bootstrapVersion,
          binaryFile: `${binaryName}.${entry.triple}.node`,
          triple: entry.triple,
          license,
          repoUrl,
        }),
      );
      raw.files = [];
      delete raw.main;
      manifest = `${JSON.stringify(raw, null, 2)}\n`;
    } else {
      const rootManifest = {
        name: pkgJson.name,
        version: bootstrapVersion,
        description: pkgJson.description ?? "",
        ...(license ? { license } : {}),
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

/** Fills in `repository` from the Git remote, since npm checks it against the repository that publishes. */
function setRepository(cwd, pkgJson) {
  if (pkgJson.repository) return;
  const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8" });
  const [, repo] = /(?:^|[@/])github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?\s*$/.exec(remote.stdout ?? "") ?? [];
  if (!repo) {
    console.log("note: npm needs `repository` in package.json to publish from GitHub. Add it, or add a GitHub remote named 'origin' and run this again.");
    return;
  }
  pkgJson.repository = { type: "git", url: `git+https://github.com/${repo}.git` };
  writeFileSync(join(cwd, "package.json"), `${JSON.stringify(pkgJson, null, 2)}\n`);
  console.log(`ok: set repository in package.json to ${repo}`);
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
  const targets = pkgJson?.bloodpact?.targets ?? DEFAULT_TARGETS;

  findBloodBin(); // Sets `bloodVersion`.
  const wfDir = join(cwd, ".github", "workflows");
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(join(wfDir, "ci.yml"), core.generateCiYml(targets, bloodVersion));
  console.log("ok: wrote .github/workflows/ci.yml");

  if (!flags.ciOnly) {
    writeFileSync(join(wfDir, "release.yml"), core.generateReleaseYml(binaryName, targets, bloodVersion));
    console.log("ok: wrote .github/workflows/release.yml");
    if (pkgJson) setRepository(cwd, pkgJson);
  }
}

async function cmdCheck() {
  const cwd = process.cwd();
  ensurePackages(cwd);
  run(findBloodBin(), ["check"], cwd);
}

async function cmdTest() {
  const cwd = process.cwd();
  ensurePackages(cwd);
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
