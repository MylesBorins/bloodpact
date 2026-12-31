import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CLI, ROOT, withAddon } from "../fixtures/addon.mjs";

describe("addons with more than one file or package", () => {
  it("exports from every file, names clashing types apart, and uses a dependency's services", () => {
    const lib = `namespace multi
pub struct Item { id: u32 = 1, note: str = "none" }
pub struct ItemInput { id: u32 }
pub struct Counter { count: u32 }
pub enum Choice<T> { Nothing, Picked { value: T, weight: u32 = 5 } }

@derive(bloodpact.Export)
pub fn item(value: Item) -> Item { value.clone() }
@derive(bloodpact.Export)
pub fn item_input(value: ItemInput) -> ItemInput { value.clone() }
@derive(bloodpact.Export)
pub fn Counter.next(c: Counter) -> Counter { Counter { count: c.count + 1 } }
@derive(bloodpact.Export)
pub fn choose(value: Choice<str>) -> Choice<str> { value.clone() }
@derive(bloodpact.Export)
pub fn setting() -> str needs { helper.Setting } { helper.Setting.value() }
@derive(bloodpact.Async)
pub fn setting_later() -> str needs { helper.Setting } { helper.Setting.value() }
`;
    withAddon("multi", lib, (dir, run) => {
      mkdirSync(join(dir, "deep", "er"), { recursive: true });
      writeFileSync(join(dir, "deep", "er", "more.blood"), `namespace multi.deep
pub struct Item { name: str }
@derive(bloodpact.Export)
pub fn named(name: str) -> Item { Item { name: name.clone() } }
`);
      mkdirSync(join(dir, "vendor", "helper"));
      writeFileSync(join(dir, "vendor", "helper", "package.blood"), 'Package { name: "helper" }\n');
      writeFileSync(join(dir, "vendor", "helper", "lib.blood"), `namespace helper
pub service Source default Source.FromEnv { fn read() -> str }
pub layer Source.FromEnv: Source needs { std.sys.Env } {
    fn read() -> str { std.sys.Env.var("BLOODPACT_SETTING") ?? "unset" }
}
pub service Setting { fn value() -> str }
priv fn load() -> str needs { Source } { Source.read() }
pub layer Setting.Live: Setting needs { Source } {
    let read_once: str = load()
    fn value() -> str { read_once.clone() }
}
`);
      const edit = (file, from, to) => {
        const path = join(dir, file);
        const before = readFileSync(path, "utf8");
        assert.ok(before.includes(from), before);
        writeFileSync(path, before.replace(from, to));
      };
      edit("workspace.blood", '"vendor/bloodpact"', '"vendor/bloodpact", "vendor/helper"');
      edit("package.blood", "deps: [", 'deps: [\n        Dep { name: "helper", source: .Path { path: "vendor/helper" } }');

      run(CLI, "build");
      const out = run("--input-type=module", "-e", `
        import * as m from "./index.mjs";
        const settings = [m.setting()];
        process.env.BLOODPACT_SETTING = "on";
        settings.push(m.setting(), await m.settingLater());
        console.log(JSON.stringify([
          m.item(), m.item({ note: "x" }), m.itemInput({ id: 3 }), m.next({ count: 1 }), m.named("a"),
          m.choose("nothing"), m.choose({ $: "picked", value: "v", weight: 2 }), settings,
        ]));`);
      // The setting changes because layers are created for each call.
      assert.deepEqual(JSON.parse(out), [
        { id: 1, note: "none" }, { id: 1, note: "x" }, { id: 3 }, { count: 2 }, { name: "a" },
        "nothing", { $: "picked", value: "v", weight: 2 }, ["unset", "on", "on"],
      ]);
      const dts = readFileSync(join(dir, "index.d.mts"), "utf8");
      const names = [...dts.matchAll(/^export (?:interface|type) (\w+)/gm)].map((m) => m[1]);
      assert.equal(new Set(names).size, names.length, names.join());
      writeFileSync(join(dir, "use.mts"), `import { item, itemInput, named, choose } from "./index.mjs";
const note: string = item({ id: 2 }).note;
const id: number = itemInput({ id: 1 }).id;
const name: string = named("a").name;
choose({ $: "picked", value: "v", weight: 1 });
// @ts-expect-error id is required here
itemInput({});
void [note, id, name];
`);
      run(join(ROOT, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--strict", "--module", "nodenext", "--target", "es2022", "use.mts");
    });
  });

  it("provides every host service", () => {
    const services = ["Clock", "Dns", "Env", "Fs", "Net", "Poll", "Process", "Random", "Signals", "Stdio", "TlsRoots", "Tty", "Unix"];
    const lib = `namespace host
@derive(bloodpact.Export)
pub fn touch() -> bool needs { ${services.map((s) => `std.sys.${s}`).join(", ")} } { std.sys.Clock.now() > 0 }
`;
    withAddon("host", lib, (_dir, run) => {
      run(CLI, "build");
      assert.equal(run("-p", 'require("./host.node").touch()'), "true\n");
    });
  });

  it("explains a layer it cannot provide", () => {
    const lib = `namespace nolayer
pub service Db { fn n() -> u32 }
@derive(bloodpact.Export)
pub fn count() -> u32 needs { Db } { Db.n() }
`;
    withAddon("nolayer", lib, (dir, run) => {
      const res = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8" });
      assert.equal(res.status, 1);
      assert.match(res.stderr, /'nolayer\.count' needs 'Db', but there is no layer 'nolayer\.Db\.Live'\. .*choose a layer inside 'nolayer\.count'/);
      writeFileSync(join(dir, "lib.blood"), `${lib}pub layer Db.Live(size: u32): Db { fn n() -> u32 { size } }\n`);
      const params = spawnSync(process.execPath, [CLI, "build"], { cwd: dir, encoding: "utf8" });
      assert.match(params.stderr, /its layer 'nolayer\.Db\.Live' takes parameters/);

      // The way out that the errors suggest.
      const inside = lib.replace("pub fn count() -> u32 needs { Db } { Db.n() }", `pub fn count() -> u32 { provide { Db.Live(7) } { read() } }
priv fn read() -> u32 needs { Db } { Db.n() }
pub layer Db.Live(size: u32): Db { fn n() -> u32 { size } }`);
      writeFileSync(join(dir, "lib.blood"), inside);
      run(CLI, "build");
      assert.equal(run("-p", 'require("./nolayer.node").count()'), "7\n");
    });
  });
});
