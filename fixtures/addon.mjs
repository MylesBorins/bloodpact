import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CLI = join(ROOT, "bin", "bloodpact.mjs");
export const read = (...path) => readFileSync(join(ROOT, ...path), "utf8");
export const bloodBlocks = (markdown) => [...markdown.matchAll(/```blood\n(.*?)```/gs)].map((m) => m[1]);

export function runIn(cwd, ...args) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  return res.stdout;
}

/** Scaffolds an addon in `dir` with a new `lib.blood`. */
export function scaffold(dir, lib) {
  runIn(ROOT, CLI, "new", dir, "--local", join(ROOT, "pkg", "bloodpact"));
  writeFileSync(join(dir, "lib.blood"), lib);
}

/** Scaffolds an addon in a temporary directory and passes `run`, a CLI runner, to `check`. */
export function withAddon(name, lib, check) {
  const tmp = mkdtempSync(join(tmpdir(), "bloodpact-addon-"));
  const dir = join(tmp, name);
  try {
    scaffold(dir, lib);
    check(dir, (...args) => runIn(dir, ...args));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
