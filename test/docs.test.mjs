import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { CLI, ROOT, bloodBlocks, read, withAddon } from "../fixtures/addon.mjs";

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

      // As on a new machine: `package.lock` exists, but nothing has downloaded the packages.
      const env = { ...process.env, BLOOD_PKG_CACHE: join(dir, "..", "empty-cache") };
      const cold = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8", env });
      assert.equal(cold.status, 0, cold.stdout + cold.stderr);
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
