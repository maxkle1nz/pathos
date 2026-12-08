import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-cli-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: join(base, "memory"),
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  delete env.CLAUDE_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  const raw = (command, options = {}) => spawnSync(node, ["--disable-warning=ExperimentalWarning", cli, ...command], {
    env, cwd, encoding: "utf8", ...options,
  });
  return { base, cwd, env, raw };
}

test("subcommand --help and -h print that subcommand's usage and an example", (t) => {
  const { raw } = sandbox(t);
  for (const [command, needle] of [
    [["memory", "decide", "--help"], "pathos memory decide '<texto>'"],
    [["memory", "checkpoint", "-h"], "pathos memory checkpoint --file"],
    [["memory", "rotate", "watch", "--help"], "pathos memory rotate watch --client"],
    [["usage", "sample", "--help"], "pathos usage sample <milestone>"],
    [["memory", "headlight", "--help"], "pathos memory headlight --transcript"],
    [["agent", "tail", "--help"], "pathos agent tail <id>"],
  ]) {
    const result = raw(command);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage:\n/);
    assert.ok(result.stdout.includes(needle), command.join(" ") + "\n" + result.stdout);
    assert.match(result.stdout, /\nExample:\n {2}pathos /);
    assert.ok(!result.stdout.includes("pathos handoff --write"), "root help leaked");
  }
  const group = raw(["memory", "--help"]);
  assert.equal(group.status, 0);
  assert.match(group.stdout, /pathos memory init <project>/);
});

test("--project works on every project command and the not-enrolled error teaches the fix", (t) => {
  const { base, raw } = sandbox(t);
  const ok = (command, options) => {
    const result = raw(command, options);
    assert.equal(result.status, 0, command.join(" ") + "\n" + result.stderr);
    return result.stdout.trim();
  };
  for (const slug of ["alpha", "beta"]) {
    const dir = join(base, slug);
    mkdirSync(dir);
    ok(["memory", "init", slug], { cwd: dir });
  }
  const elsewhere = join(base, "elsewhere");
  mkdirSync(elsewhere);
  const at = { cwd: elsewhere };

  const missing = raw(["memory", "promises"], at);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /--project <slug>/);
  assert.match(missing.stderr, /Enrolled projects: alpha, beta\./);
  assert.match(missing.stderr, /pathos memory init <slug> \(add --attach/);

  ok(["memory", "promise", "Ship the fix", "--id", "ship", "--project", "alpha"], at);
  assert.match(ok(["memory", "promises", "--project", "alpha"], at), /\[ship\] Ship the fix/);
  const checkpoint = { id: "stage-1", scope: "demo/cli", origin: "claude", title: "Stage", detail: "Done.",
    build: "abc1234", environment: "win-local", run: "run-01", next: "Next step" };
  ok(["memory", "checkpoint", "--file", "-", "--project", "alpha"], { ...at, input: JSON.stringify(checkpoint) });
  ok(["memory", "record", "--file", "-", "--project", "alpha"], { ...at, input: JSON.stringify({
    id: "note-1", kind: "reference", state: "unverified", origin: "claude", title: "Note", detail: "Detail." }) });
  assert.equal(JSON.parse(ok(["memory", "show", "stage-1", "--project", "alpha"], at))[0].id, "stage-1");
  assert.equal(JSON.parse(ok(["memory", "export", "--project", "alpha"], at)).project, "alpha");
  ok(["memory", "promise", "--done", "ship", "--proof", "merged", "--project", "alpha"], at);
  assert.equal(JSON.parse(ok(["memory", "show", "stage-1", "--project", "beta"], at)).length, 0);

  const unknown = raw(["memory", "show", "x", "--project", "gamma"], at);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown project: gamma\. Enrolled projects: alpha, beta\./);
});

test("installer --shim-dir writes pathos.cmd and a POSIX pathos that run the same CLI", (t) => {
  const { base, env } = sandbox(t);
  const installer = fileURLToPath(new URL("../bin/memory-install.mjs", import.meta.url));
  const settings = join(base, "claude-settings.json");
  const shims = join(base, "shims");
  const preview = spawnSync(node, [installer, "claude", "--preview", settings, "--shim-dir", shims], { env, encoding: "utf8" });
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).shims.applied, false);
  assert.equal(existsSync(shims), false);

  const apply = spawnSync(node, [installer, "claude", "--apply", settings, "--shim-dir", shims], { env, encoding: "utf8" });
  assert.equal(apply.status, 0, apply.stderr);
  const report = JSON.parse(apply.stdout).shims;
  assert.equal(report.applied, true);
  assert.match(report.path, /PATH/);
  const posix = readFileSync(join(shims, "pathos"), "utf8");
  assert.match(posix, /^#!\/bin\/sh\nexec '.+' --disable-warning=ExperimentalWarning '.+\/pathos\.mjs' "\$@"\n$/);
  assert.ok(!posix.includes("\\"), "POSIX shim must use forward slashes");
  assert.match(readFileSync(join(shims, "pathos.cmd"), "utf8"), /^@echo off\r\n".+" --disable-warning=ExperimentalWarning ".+pathos\.mjs" %\*\r\n$/);

  // The POSIX shim runs under sh (Git Bash on Windows) when one is available.
  const sh = spawnSync("sh", [join(shims, "pathos").replaceAll("\\", "/"), "memory", "status", "--help"], { env, encoding: "utf8" });
  if (sh.error) t.diagnostic("sh not available: " + sh.error.message);
  else {
    assert.equal(sh.status, 0, sh.stderr);
    assert.match(sh.stdout, /pathos memory status \[--project <slug>\]/);
  }
  if (process.platform === "win32") {
    const cmd = spawnSync("cmd.exe", ["/d", "/c", join(shims, "pathos.cmd"), "usage", "sample", "--help"], { env, encoding: "utf8" });
    assert.equal(cmd.status, 0, cmd.stderr);
    assert.match(cmd.stdout, /pathos usage sample <milestone>/);
  }
});
