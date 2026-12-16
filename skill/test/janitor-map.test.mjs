import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runJanitor } from "../bin/janitor-engine.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const target = "docs/system-map.yml";
const project = "map-test";
const config = { version: 1, systemMap: { target, project, include: ["src"] } };
const original = "\uFEFFversao: 1\r\nprojeto: map-test\r\nunidades:\r\n  docs: { papel: Manual }\r\n";

function fixture() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "delivery-map-"));
  const cwd = join(home, "project");
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PATHOS_MEMORY_HOME: join(home, "memory"),
    PATHOS_JANITOR_HOME: join(home, "state"), PATHOS_HOME: join(home, "private"), PATHOS_N1ND_ORIGIN: "lab",
    TMP: home, TEMP: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  for (const dir of [".pathos", "docs", "src"]) mkdirSync(join(cwd, dir), { recursive: true });
  function run(program, args, code = 0, where = cwd) {
    const r = spawnSync(program, args, { env, cwd: where, windowsHide: true, encoding: "utf8", timeout: 25000 });
    assert.equal(r.status, code, r.stdout + r.stderr);
    return r.stdout;
  }
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=test@example.invalid", "-c", "user.name=Test", ...args]);
  const janitor = (action, code) => JSON.parse(run(process.execPath, [cli, "janitor", action], code));
  const write = (path, value) => writeFileSync(join(cwd, path), value);
  const read = () => readFileSync(join(cwd, target), "utf8");
  write(".pathos/janitor.json", JSON.stringify(config));
  write(target, original);
  write("src/a.js", "export const a = 1;");
  git("init", "-b", "main");
  git("add", "--", target, "src/a.js");
  git("commit", "-m", "initial");
  return { home, cwd, run, git, janitor, write, read, env };
}

test("delivery updates YAML and catalog together, including when only the commit changed", () => {
  const { home, cwd, run, git, janitor, write, read } = fixture();
  assert.equal(janitor("check", 1).systemMap.added, 2);
  assert.equal(read(), original);
  const first = janitor("enable").systemMap;
  const baseline = read();
  assert.ok(baseline.startsWith(original));
  write("src/b.js", "export const b = 2;");
  git("add", "--", "src/b.js");
  git("commit", "-m", "b");
  const report = join(cwd, "report.md");
  run(process.execPath, [cli, "mission", "start", "--id", "mapdone", "--workspace", cwd,
    "--agent", "codex:" + join(home, "agent.log"), "--report", report], 0, home);
  write("report.md", "Delivered");
  run(process.execPath, [cli, "mission", "done", "mapdone"], 0, home);
  const status = janitor("status");
  assert.equal(status.hooks[0].event, "MissionDone");
  assert.ok(status.systemMap.builtAt > first.builtAt);
  assert.equal(status.systemMap.head, git("rev-parse", "HEAD").trim());
  assert.match(read(), /src\/b\.js:/);
  assert.match(run(process.execPath, [cli, "map", "context", "--project", project, "--files", "src/b.js"]), /src\/b\.js \[manifesto\]/);
  git("commit", "--allow-empty", "-m", "unchanged paths");
  const next = janitor("auto");
  assert.deepEqual(next.changed, []);
  assert.notEqual(next.systemMap.head, status.systemMap.head);
  janitor("restore");
  assert.equal(read(), baseline);
  assert.equal(janitor("status").enabled, false);
});

test("tampered region and wrong project preserve both the target and the previous snapshot", () => {
  const { janitor, write, read } = fixture();
  const initial = janitor("enable");
  const conflict = read().replace("src/a.js", "src/b.js");
  write(target, conflict);
  assert.match(janitor("auto", 2).error, /Manual change/);
  assert.equal(read(), conflict);
  assert.equal(janitor("status").systemMap.builtAt, initial.systemMap.builtAt);
  write(target, original.replace("map-test", "other"));
  janitor("disable");
  assert.match(janitor("enable", 2).error, /matching project/);
});

test("catalog failure rolls back the protected YAML batch", () => {
  const { cwd, read } = fixture();
  const systemMap = {
    plan() { return { text: original + "# Change\r\n", verify() {}, publish() { throw Error("catalog failed"); } }; },
    guard() {},
  };
  assert.throws(() => runJanitor(cwd, config, { apply: true, systemMap }), /catalog failed/);
  assert.equal(read(), original);
});

test("standalone native hook returns while a hidden worker rechecks the map and records completion", async () => {
  const { cwd, env, git, janitor, write, read } = fixture();
  const first = janitor("enable").systemMap;
  write("src/native.js", "export const native = 1;");
  git("add", "--", "src/native.js");
  git("commit", "-m", "native");
  const script = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
  const proc = spawnSync(process.execPath, [script, "codex"], {
    env: { ...env, PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0" }, cwd, timeout: 8000,
    windowsHide: true, encoding: "utf8", input: JSON.stringify({ cwd, hook_event_name: "SubagentStop" }),
  });
  assert.equal(proc.status, 0, proc.stderr);
  const deadline = Date.now() + 20000;
  let state;
  do {
    await new Promise(resolve => setTimeout(resolve, 250));
    state = janitor("status");
  } while (Date.now() < deadline && !state.hooks.length);
  assert.equal(state.hooks[0]?.event, "SubagentStop");
  assert.equal(state.hooks[0].changed, 1);
  assert.equal(state.hooks[0].lab, true);
  assert.notEqual(first.head, state.systemMap.head);
  assert.match(read(), /src\/native\.js/);
});
