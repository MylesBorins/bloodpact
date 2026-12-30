import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { CLI, scaffold } from "../fixtures/addon.mjs";

const shared = `namespace refuse
pub struct Twin { a_b: u32, aB: u32 }
pub struct Tree { kids: Vec<Tree> }
pub struct Secret { priv key: u32 }
pub struct Row { cells: [u32; 4] }
`;

const exported = (fn) => `@derive(bloodpact.Export)\npub ${fn} {}\n`;
const async = (fn) => `@derive(bloodpact.Async)\npub ${fn} {}\n`;

const cases = {
  "maps": [exported("fn go(m: std.Map<str, u32>)"), /m: `std\.Map` cannot cross/],
  "`mut` parameters": [exported("fn go(mut n: u32)"), /n: `mut` parameters/],
  "reserved words": [exported("fn delete()"), /`delete` is a reserved word/],
  "parameters whose names collide": [exported("fn go(a_b: u32, aB: u32)"), /aB: another name here is also `aB`/],
  "fields whose names collide": [exported("fn go(t: Twin)"), /t\.aB: another name here is also `aB`/],
  "recursive types": [exported("fn go(t: Tree)"), /recursive types cannot cross/],
  "nested options": [exported("fn go(v: Option<Option<u32>>)"), /v: .*nested `Option`/],
  "private fields": [exported("fn go(s: Secret)"), /s: `refuse\.Secret` has a private field, `key`/],
  "arrays in arguments": [exported("fn go(a: Row)"), /a\.cells: use a `Vec` here/],
  "`Value` in async functions": [async("fn go(v: Vec<bloodpact.Value>)"), /v: `bloodpact\.Value` cannot be used in an async/],
  "`Node` in async functions": [async("fn go() needs { bloodpact.Node }"), /cannot need `bloodpact\.Node`/],
  "packages without exports": ["", /exports nothing/],
  "private functions": ["@derive(bloodpact.Export)\npriv fn go() {}\n", /'refuse\.go' must be pub/],
  "exports whose names collide": [exported("fn go_on()") + exported("fn goOn()"), /both export `goOn`/],
  "syntax errors": ["pub fn go( {", /Could not read 'refuse':\n.*syntax_error/],
};

describe("declarations that the build refuses", { concurrency: true }, () => {
  for (const [name, [source, expected]] of Object.entries(cases)) {
    it(name, async () => {
      const tmp = mkdtempSync(join(tmpdir(), "bloodpact-refuse-"));
      const dir = join(tmp, "refuse");
      try {
        scaffold(dir, shared + source);
        const build = promisify(execFile)(process.execPath, [CLI, "build"], { cwd: dir });
        const err = await build.then(() => assert.fail("the build succeeded"), (e) => e);
        assert.match(`${err.stdout}${err.stderr}`, expected);
        assert.ok(!existsSync(join(dir, "bloodpact_entry.blood")), "a failed build must remove its entry file");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
});
