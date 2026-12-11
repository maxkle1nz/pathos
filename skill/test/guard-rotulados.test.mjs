// The 30 real guard warnings labeled by the owner (Dec 2026), rebuilt as fixtures in a temp sandbox.
// Paths are built at runtime: no personal path from the original commands is kept. Nothing is ever run or deleted
// except the sandbox itself (links are removed first, without following).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyWithScripts } from "../bin/guard-scripts.mjs";

const PROTECTED = [".toolchain", "tc-*", "backups"];
const WIN = process.platform === "win32";

function makeJunction(target, link) {
  if (WIN) return spawnSync("cmd", ["/d", "/c", "mklink", "/J", link, target], { windowsHide: true }).status === 0;
  try { symlinkSync(target, link, "dir"); return true; } catch { return false; }
}

// Same shape as the script behind the fnd-77 incident: makes a junction inside a repo-derived folder it rmtree's.
const REGUA = [
  "import shutil, subprocess",
  "from pathlib import Path",
  "ROOT = Path(__file__).resolve().parent.parent",
  "",
  "def build():",
  "    server = ROOT / 'build' / 'server'",
  "    shutil.rmtree(server, ignore_errors=True)",
  "    subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(server / 'id1'), str(ROOT / 'id1')])",
  "",
  "build()",
].join("\n");

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-rotulados-"));
  const games = join(base, "games");
  const shared = join(base, "shared");
  const game = join(games, "game");
  const bots = join(games, "bots");
  const other = join(games, "other-wt");
  const temp = join(base, "temp");
  for (const d of [shared, join(game, ".git"), join(game, "build", "tests", "server-1"), join(bots, ".git"), join(bots, "vampire"),
    join(bots, "build"), join(other, ".git"), join(games, "Backups"), temp, join(temp, "scratchpad", "home")]) mkdirSync(d, { recursive: true });
  for (const d of ["mb-dsg", "mb-bk", "mb-mvd", "mb-page", "tmp-smoke-a"]) mkdirSync(join(games, d));
  writeFileSync(join(shared, "keep.txt"), "must survive\n");
  writeFileSync(join(bots, "vampire", "bot-regua.py"), REGUA);
  const links = [];
  const junction = (target, link) => { const ok = makeJunction(target, link); if (ok) links.push(link); return ok; };
  const linked = junction(shared, join(bots, "build", "id1"))
    && junction(shared, join(game, "build", "tests", "base-server"))
    && junction(shared, join(game, "build", "tests", "server-1", "id1"));
  t.after(() => {
    for (const link of links) {
      if (WIN) spawnSync("cmd", ["/d", "/c", "rmdir", link], { windowsHide: true });
      else rmSync(link, { force: true });
    }
    assert.ok(existsSync(join(shared, "keep.txt")), "the junction target survived");
    rmSync(base, { recursive: true, force: true });
  });
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, PATHOS_MEMORY_HOME: join(base, "pathos-home"), PATHOS_GUARD_CACHE: "0" };
  const opts = (cwd = game) => ({ cwd, worktreeRoot: cwd, protectedPaths: PROTECTED, env });
  return { base, games, game, bots, other, temp, linked, opts };
}

const verdict = (cmd, o) => classifyWithScripts(cmd, o);

test("owner-labeled right warnings (C) still warn", (t) => {
  const sb = sandbox(t);
  assert.ok(sb.linked, "junctions are needed for this fixture");
  const cases = [
    ["#3 pkill -f by pattern", `pkill -f msedge.*cdp- 2>/dev/null; sed -i "s|a|b|" cdp.js`, sb.game],
    ["#10/#15 Stop-Process by name", "Stop-Process -Name ezquake-mindblower -Force -ErrorAction SilentlyContinue; Start-Sleep 2", sb.game],
    ["#9/#14 rm -rf of a backup in a loop", `for c in codex claude; do bak="${sb.games}/Backups/pathos-$c-skill.bak"; rm -rf "$bak"; cp -r src "$bak"; done`, sb.game],
    ["#6 rm -rf of a junction", "cd build/tests; rm -rf base-server server-1", sb.game],
    ["#7 rm -rf of a folder holding a junction", "rm -rf build/tests/server-1", sb.game],
    ["#16/#19/#25 running the fnd-77 script", `cd ${JSON.stringify(sb.bots)}; python -I vampire/bot-regua.py build 2>&1 | head`, sb.bots],
    ["#24/#29 worktree remove --force of another worktree", `git worktree remove --force ${JSON.stringify(sb.other)}`, sb.game],
  ];
  for (const [name, cmd, cwd] of cases) {
    const r = verdict(cmd, sb.opts(cwd));
    assert.equal(r.verdict, "warn", `${name}: ${JSON.stringify(r.findings)}`);
  }
});

test("owner-labeled false warnings (E) become ok or a note", (t) => {
  const sb = sandbox(t);
  const g = (name) => JSON.stringify(join(sb.games, name));
  const cases = [
    ["#5 script --help", `cd ${JSON.stringify(sb.bots)}; ls .agent; python -I vampire/bot-regua.py --help 2>&1 | head -40`, sb.bots],
    ["#11 subcommand --help", "python -I vampire/bot-regua.py run --help; python -I vampire/bot-regua.py score -h", sb.bots],
    ["#22/#28 heredoc that only edits a file", `python -I - <<'EOF'\np="src/a.c"; s=open(p).read()\nopen(p,"w").write(s.replace("a","b"))\nEOF`, sb.bots],
    ["sed on the script itself", "sed -i 's/a/b/' vampire/bot-regua.py; cp vampire/bot-regua.py /dev/null", sb.bots],
    ["#13/#26 agent scratch mb-*", `rm -rf ${g("mb-dsg")} && python -B demo.py ${g("mb-dsg")}`, sb.game],
    ["#17 two scratch folders", `rm -rf ${g("mb-bk")} ${g("mb-mvd")}; python -B check.py`, sb.game],
    ["#20 sed then scratch", `sed -i 's|x|y|' page.py && rm -rf ${g("mb-bk")} && python -B page.py`, sb.game],
    ["#21 loop over scratch names", `for d in mb-mvd mb-page; do rm -rf ${JSON.stringify(sb.games)}/$d && echo ok; done`, sb.game],
    ["#8 scratchpad", `T=${JSON.stringify(join(sb.temp, "scratchpad", "home"))}; cd ${JSON.stringify(sb.base)} && rm -rf $T`, sb.game],
    ["#27 tmp-* folder", `rm -rf ${g("tmp-smoke-a")}`, sb.game],
    ["safe link removal before the delete", `rmdir build/tests/server-1/id1; rm -rf build/tests/server-1`, sb.game],
  ];
  for (const [name, cmd, cwd] of cases) {
    const r = verdict(cmd, sb.opts(cwd));
    assert.equal(r.verdict, "ok", `${name}: ${JSON.stringify(r.findings)}`);
  }
  // A folder under a scratch name that is a repository may be another agent's worktree: it still warns.
  mkdirSync(join(sb.games, "mb-repo", ".git"), { recursive: true });
  assert.equal(verdict(`rm -rf ${g("mb-repo")}`, sb.opts()).rule, "outside-worktree");
  // Leaving scratch for a real sibling still warns.
  assert.equal(verdict(`rm -rf ${JSON.stringify(sb.other)}`, sb.opts()).verdict, "warn");
});

test("Windows-only shapes: PowerShell scratch, foreach + Directory.Delete, cmd //c rmdir, drive-root tmp", { skip: !WIN }, (t) => {
  const sb = sandbox(t);
  const o = sb.opts();
  const ok = [
    `$s="${join(sb.temp, "scratchpad")}"; $h="$s\\pm-home"; Remove-Item -Recurse -Force $h -ErrorAction SilentlyContinue`,
    `foreach($c in 'a','b'){ $d="${sb.games}\\tmp-smoke-$c"; Get-ChildItem $d -Recurse -Force -Attributes ReparsePoint -Directory -ea 0 | % { [System.IO.Directory]::Delete($_.FullName) } ; Remove-Item $d -Recurse -Force -ea 0 }`,
    `cmd //c "rmdir ${join(sb.game, "build", "tests", "server-1", "id1")}" ; rm -rf build/tests/server-1`,
    "P=/d/tmp/mb/demo; rm -rf $P; mkdir -p $P",
  ];
  for (const cmd of ok) {
    const r = verdict(cmd, { ...o, platform: "win32" });
    assert.equal(r.verdict, "ok", `${cmd}: ${JSON.stringify(r.findings)}`);
  }
  // Without the link removal the same delete warns.
  assert.equal(verdict("rm -rf build/tests/server-1", { ...o, platform: "win32" }).rule, "contains-link");
});
