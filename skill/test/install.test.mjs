import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../bin/install.mjs", import.meta.url));
const read = path => readFileSync(path, "utf8");

function fixture(client = "codex") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pathos install ' ")));
  const env = { ...process.env, HOME: home, USERPROFILE: home,
    CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude"),
    PATHOS_MEMORY_HOME: join(home, "memory") };
  const root = join(home, client);
  const config = join(root, client === "codex" ? "hooks.json" : "settings.json");
  const exec = (...args) => spawnSync(process.execPath, args, { env, cwd: home, windowsHide: true, encoding: "utf8" });
  const install = (...args) => exec(script, client, "--json", ...args);
  const ok = (...args) => {
    const result = install(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { root, config, home, exec, install, ok };
}

for (const client of ["codex", "claude"]) {
  test(client + " previews without writes, installs offline, preserves hooks and repeats without changes", () => {
    const { root, config, exec, ok, home } = fixture(client);
    const preview = ok("--hooks");
    assert.ok(preview.count > 10);
    assert.match(preview.n1nd.version, /^\d+\./);
    assert.equal(preview.n1nd.python, "3.10+");
    assert.equal(preview.n1nd.promptHookRequested, true);
    assert.ok(preview.addedEvents.includes("UserPromptSubmit"));
    assert.equal(preview.files.filter(x => x.file.endsWith(".py") && x.file.includes(join("bin", "n1nd"))).length,
      preview.n1nd.modules);
    assert.ok(!existsSync(root) && !existsSync(preview.bin));
    const first = ok("--apply");
    assert.equal(first.config, null);
    const global = join(root, client === "codex" ? "AGENTS.md" : "CLAUDE.md");
    assert.match(read(global), /pathos n1nd advise/);
    assert.equal(read(join(root,"skills","n1nd","SKILL.md")), read(join(first.target,"N1ND.md")));
    assert.ok(existsSync(join(first.target,"bin","n1nd-gold.mjs")));
    assert.equal(first.n1nd.promptHookRequested, false);
    assert.match(read(join(first.target, "N1ND.md")), /n1nd advise/);
    assert.ok(existsSync(join(first.target, "bin", "n1nd-brief.mjs")));
    assert.ok(!existsSync(config));
    assert.match(read(join(first.target, "LICENSE")), /maxkle1nz/);
    assert.match(read(join(first.target, "agy", "LICENSE")), /Max Kle1nz/);
    assert.ok(!existsSync(join(first.target, "test")));
    assert.ok(read(join(first.bin, "pathos.cmd")).includes(first.cli));
    const help = exec(first.cli, "--help");
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /pathos memory/);
    const before = JSON.stringify({ existing: true, hooks: { Stop: [{ hooks: [{ command: "other" }] }] } });
    writeFileSync(config, before);
    const applied = ok("--apply", "--hooks");
    assert.equal(applied.count, 1);
    assert.equal(read(applied.files[0].backup), before);
    const after = JSON.parse(read(config));
    assert.equal(after.existing, true);
    assert.equal(after.hooks.UserPromptSubmit.length, 1);
    assert.equal(after.hooks.Stop[0].hooks[0].command, "other");
    assert.match(after.hooks.Stop[1].hooks[0].command, /skills[\\/]pathos[\\/]bin[\\/]memory-hook\.mjs/);
    assert.equal(ok("--apply", "--hooks").count, 0);
    assert.ok(!existsSync(join(home, "memory")));
    const advice = exec(first.cli, "n1nd", "advise", "Copy lines from two files");
    assert.equal(advice.status, 0, advice.stderr);
    assert.equal(JSON.parse(advice.stdout).choice, "plan");
  });
}

test("upgrade preserves user files and backs up changed packaged files", () => {
  const { ok, install } = fixture();
  const { target } = ok("--apply", "--no-shim");
  const manual = join(target, "PATHOS.md");
  writeFileSync(manual, "edited");
  writeFileSync(join(target, "mine.txt"), "user");
  assert.match(install("--apply").stderr, /--upgrade/);
  assert.equal(read(manual), "edited");
  const next = ok("--apply", "--upgrade", "--no-shim");
  assert.equal(read(next.files[0].backup), "edited");
  assert.equal(read(join(target, "mine.txt")), "user");
  assert.equal(ok("--no-shim").count, 0);
});

test("bad settings, duplicate PATHOS hooks, and foreign launchers fail before installation", () => {
  const { ok, root, config, home, install } = fixture();
  mkdirSync(root);
  const target = ok().target;
  for (const old of ["{", "[]", '{"hooks":{"Stop":[{"hooks":[{"command":"node old/memory-hook.mjs"}]}]}}']) {
    writeFileSync(config, old);
    assert.equal(install("--apply", "--hooks").status, 1);
    assert.equal(read(config), old);
    assert.ok(!existsSync(target));
  }
  writeFileSync(join(home, "pathos"), "foreign");
  assert.match(install("--bin-dir", home, "--apply", "--upgrade").stderr, /Different launcher/);
  assert.equal(read(join(home, "pathos")), "foreign");
  assert.ok(!existsSync(target));
});

test("even --upgrade refuses linked ancestors and unrelated skills", () => {
  const { root, install, home } = fixture();
  const actual = join(home, "external");
  mkdirSync(root);
  mkdirSync(actual);
  symlinkSync(actual, join(root, "skills"), process.platform === "win32" ? "junction" : "dir");
  assert.match(install("--upgrade", "--apply").stderr, /link/);
  assert.ok(!existsSync(join(actual, "pathos")));
  const other = fixture();
  const target = other.ok().target;
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "SKILL.md"), "name: other");
  assert.match(other.install("--upgrade", "--apply").stderr, /Unrecognized/);
});

test("missing N1ND modules block installation before any profile change", () => {
  const { home, root, exec } = fixture();
  for (const name of ["bin/install.mjs", "skill/bin/hook-config.mjs", "skill/bin/pathos-shims.mjs",
    "skill/bin/n1nd.mjs", "skill/bin/n1nd-policy.mjs", "skill/bin/n1nd-metrics.mjs", "skill/bin/n1nd-meter.mjs"]) {
    const path = join(home, ...name.split("/"));
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, read(fileURLToPath(new URL("../../" + name, import.meta.url))));
  }
  const result = exec(join(home, "bin", "install.mjs"), "codex", "--hooks", "--apply");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing runtime file bin\/n1nd\/__init__.py/);
  assert.ok(!existsSync(root));
});

test("global upgrade preserves owner text, backs up and refuses broken markers",()=>{
  const {root,ok,install}=fixture();
  mkdirSync(root);
  const file=join(root,"AGENTS.md");
  const text="owner rules\r\n<!-- pathos-guidance -->old<!-- /pathos-guidance -->\r\nfooter";
  writeFileSync(file,text);
  const result=ok("--apply","--upgrade");
  assert.equal(read(result.files.find(x=>x.file===file).backup),text);
  assert.ok(read(file).startsWith("owner rules\r\n"));
  assert.ok(read(file).endsWith("\r\nfooter"));
  assert.equal(ok("--apply","--upgrade").count,0);
  writeFileSync(file,"<!-- pathos-guidance -->");
  assert.match(install("--apply","--upgrade").stderr,/Ambiguous/);
});
