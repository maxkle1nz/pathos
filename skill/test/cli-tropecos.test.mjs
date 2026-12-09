import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  const raw = (command, options = {}) => spawnSync(node, ["--disable-warning=ExperimentalWarning", cli, ...command], {
    env, cwd, encoding: "utf8", ...options,
  });
  return { base, cwd, env, raw };
}

for (const stream of ["stdout", "stderr"]) {
  test(`CLI exits successfully when the ${stream} reader closes early`, async (t) => {
    const { cwd, env } = sandbox(t);
    const write = `process.on("message", (message) => {
      if (message === "start") process.${stream}.write("ready");
      if (message === "write") process.${stream}.write("after close", (error) => { if (!error) process.exit(1); });
    });`;
    const child = spawn(node, ["--disable-warning=ExperimentalWarning",
      "--import", "data:text/javascript," + encodeURIComponent(write), cli, "memory", "--help"],
    { cwd, env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const reader = child[stream];
    if (stream === "stderr") child.stdout.once("data", () => child.send("start"));
    else child.stderr.resume();
    reader.once("data", () => reader.destroy());
    reader.once("close", () => child.send("write"));
    assert.deepEqual(await once(child, "close"), [0, null]);
  });
}

test("CLI still fails on a stream error other than EPIPE", (t) => {
  const { cwd, env } = sandbox(t);
  const emit = 'setTimeout(() => process.stdout.emit("error", Object.assign(new Error("write failed"), {code: "EIO"})), 200);';
  const cliArgs = ["--import", "data:text/javascript," + encodeURIComponent(emit), cli, "memory", "--help"];
  const failed = spawnSync(node, cliArgs, { cwd, env, encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Error: write failed/);
});

test("subcommand --help and -h print that subcommand's usage and an example", (t) => {
  const { raw } = sandbox(t);
  for (const [command, needle] of [
    [["memory", "decide", "--help"], "pathos memory decide '<texto>'"],
    [["memory", "idea", "--help"], 'pathos memory idea "<text>"'],
    [["memory", "ideas", "--help"], "pathos memory ideas [--project <slug>|--all]"],
    [["memory", "checkpoint", "-h"], "pathos memory checkpoint --file"],
    [["memory", "rotate", "watch", "--help"], "pathos memory rotate watch --client"],
    [["usage", "sample", "--help"], "pathos usage sample [<milestone>"],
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
  assert.equal(missing.stderr.trim().split("Try: ").at(-1), "pathos memory init elsewhere");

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

test("an unenrolled directory gets an available slug derived from its name", (t) => {
  const { base, raw } = sandbox(t);
  assert.equal(raw(["memory", "init", "my-demo"]).status, 0);
  const cwd = join(base, "My Démo");
  mkdirSync(cwd);
  const result = raw(["memory", "promises"], { cwd });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim().split("Try: ").at(-1), "pathos memory init my-demo-2");
});

test("a linked worktree finds the primary checkout enrolled before Git initialization", (t) => {
  const { base, cwd, env, raw } = sandbox(t);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  assert.equal(raw(["memory", "init", "primary"]).status, 0);
  git("init", "--quiet", "--separate-git-dir", join(base, "git-storage"));
  git("config", "core.worktree", cwd.replaceAll("\\", "/"));
  git("-c", "user.name=PATHOS Test", "-c", "user.email=pathos@example.invalid",
    "commit", "--allow-empty", "--quiet", "-m", "Initial");
  const linked = join(base, "branch checkout");
  git("worktree", "add", "--quiet", "--detach", linked);
  const result = raw(["memory", "status"], { cwd: linked });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).project, "primary");
  const attach = raw(["memory", "init", "primary", "--attach"], { cwd: linked });
  assert.deepEqual(JSON.parse(attach.stdout), { project: "primary", existing: true });

  const emptyEnv = { PATHOS_MEMORY_HOME: join(base, "empty") };
  const missing = raw(["memory", "promises"], { cwd: linked, env: { ...env, ...emptyEnv } });
  assert.equal(missing.stderr.trim().split("Try: ").at(-1), "pathos memory init project");
});

test("invalid checkpoint identifiers show the received value and expected format", (t) => {
  const { raw } = sandbox(t);
  assert.equal(raw(["memory", "init", "demo"]).status, 0);
  const checkpoint = { id: "stage", scope: "demo/cli", origin: "claude", title: "Stage",
    detail: "Done.", build: "abc1234", environment: "win-local", run: "Claude 2417", next: "Next step" };
  const result = raw(["memory", "checkpoint", "--file", "-"], { input: JSON.stringify(checkpoint) });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'PATHOS error: Invalid identifier: run="Claude 2417" (allowed: lowercase letters, digits, \'.\', \'_\', \'-\'; start with a letter or digit; 1-96 characters; e.g. claude-2417).');
});

test("decide accepts aliases and matching IDs, and suggests a full command when IDs disagree", (t) => {
  const { raw } = sandbox(t);
  assert.equal(raw(["memory", "init", "demo"]).status, 0);
  const first = raw(["memory", "decide", "--text", "First decision", "--id", "one"]);
  assert.equal(first.status, 0, first.stderr);
  const updated = raw(["memory", "decide", "--title", "Revised decision", "--id", "one", "--supersedes", "one"]);
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(raw(["memory", "decisions"]).stdout, /\[one\] Revised decision/);
  const different = raw(["memory", "decide", "Revised decision", "--id", "two", "--supersedes", "one"]);
  assert.equal(different.status, 1);
  assert.equal(different.stderr.trim().split("Try: ").at(-1), 'pathos memory decide "Revised decision" --supersedes one');
  const duplicated = raw(["memory", "decide", "One", "--title", "Two"]);
  assert.equal(duplicated.status, 1);
  assert.equal(duplicated.stderr.trim().split("Try: ").at(-1), 'pathos memory decide "<texto>"');
});

test("unsupported --project names the supported commands and preserves the rest of the invocation", (t) => {
  const { raw } = sandbox(t);
  for (const [command, expected] of [
    [["memory", "init", "demo"], "pathos memory init demo"],
    [["memory", "rotate", "watch", "--client", "codex"], "pathos memory rotate watch --client codex"],
    [["usage", "dashboard", "--out", "usage rows.html"], 'pathos usage dashboard --out "usage rows.html"'],
    [["usage", "report", "--daily"], "pathos usage report --daily"],
    [["usage", "pace", "--client", "codex"], "pathos usage pace --client codex"],
  ]) {
    const result = raw([...command, "--project", "demo"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Commands that accept --project: .*memory status,.*memory rotate status, usage sample, usage mark\./);
    assert.equal(result.stderr.trim().split("Try: ").at(-1), expected);
  }
});

for (const [command, valid, expected] of [
  [["usage", "sampl"], /sample, mark, quota, report/, "pathos usage sample"],
  [["memory", "stats"], /init, decide, decisions, norte, checks/, "pathos memory status"],
  [["memory", "rotate", "list"], /policy, status, watch, close, evaluate, resume, dismiss/, "pathos memory rotate status"],
  [["agent", "ls"], /status, quota, models, new, send, show, tail, ledger, gc, doctor/, "pathos agent ledger"],
]) {
  test(`${command.join(" ")} lists valid subcommands and suggests a correction`, (t) => {
    const { raw } = sandbox(t);
    const result = raw(command);
    assert.equal(result.status, 1);
    assert.match(result.stderr, valid);
    assert.equal(result.stderr.trim().split("Try: ").at(-1), expected);
  });
}

test("installer --shim-dir writes launchers and preserves quotes, spaces and POSIX paths in Git Bash", (t) => {
  const { base, cwd, env, raw } = sandbox(t);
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
  assert.match(posix, /^#!\/bin\/sh\nexport MSYS2_ARG_CONV_EXCL='\*'\nexec '.+' --disable-warning=ExperimentalWarning '.+\/pathos\.mjs' "\$@"\n$/);
  assert.ok(!posix.includes("\\"), "POSIX shim must use forward slashes");
  assert.match(readFileSync(join(shims, "pathos.cmd"), "utf8"), /^@echo off\r\n".+" --disable-warning=ExperimentalWarning ".+pathos\.mjs" %\*\r\n$/);

  // The POSIX shim runs under sh (Git Bash on Windows) when one is available.
  assert.equal(raw(["memory", "init", "demo"]).status, 0);
  const title = 'Keep "quotes" and spaces';
  const check = "/tmp/proof-script";
  const sh = spawnSync("sh", ["-c",
    'cd "$1" && export PATH="$PWD:$PATH" && cd "$2" || exit; shift 2; unset MSYS2_ARG_CONV_EXCL; pathos "$@"',
    "sh", shims.replaceAll("\\", "/"), cwd.replaceAll("\\", "/"), "memory", "decide", title, "--check", check],
  { env, cwd, encoding: "utf8" });
  if (sh.error) t.diagnostic("sh not available: " + sh.error.message);
  else {
    assert.equal(sh.status, 0, sh.stderr);
    const decision = JSON.parse(sh.stdout);
    assert.equal(decision.title, title);
    assert.equal(decision.check.cmd, check);
  }
  if (process.platform === "win32") {
    const cmd = spawnSync("cmd.exe", ["/d", "/c", join(shims, "pathos.cmd"), "usage", "sample", "--help"], { env, encoding: "utf8" });
    assert.equal(cmd.status, 0, cmd.stderr);
    assert.match(cmd.stdout, /pathos usage sample \[<milestone>/);
  }
});

test("usage sample accepts --label/--milestone, defaults the milestone and infers the Claude session", (t) => {
  const { base, cwd, env, raw } = sandbox(t);
  const ok = (command, options) => {
    const result = raw(command, options);
    assert.equal(result.status, 0, command.join(" ") + "\n" + result.stderr);
    return JSON.parse(result.stdout);
  };
  raw(["memory", "init", "alpha"]);
  const sessions = join(env.CLAUDE_CONFIG_DIR, "projects", realpathSync.native(cwd).replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(sessions, { recursive: true });
  const transcript = (id, mtime) => {
    const file = join(sessions, id + ".jsonl");
    writeFileSync(file, JSON.stringify({ type: "assistant", sessionId: id, message: { id: "m-" + id, model: "claude-test",
      usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3 } } }) + "\n");
    utimesSync(file, mtime, mtime);
  };
  transcript("11111111-1111-4111-8111-111111111111", new Date(Date.now() - 60_000));
  transcript("22222222-2222-4222-8222-222222222222", new Date());

  const inferred = ok(["usage", "sample", "--label", "etapa-1", "--client", "claude"]);
  assert.equal(inferred.mark, "etapa-1");
  assert.deepEqual(inferred.sessionInferred, { id: "22222222-2222-4222-8222-222222222222", via: "latest-transcript" });

  const fromEnv = ok(["usage", "sample", "--milestone", "etapa-2", "--client", "claude"],
    { env: { ...env, CLAUDE_SESSION_ID: "11111111-1111-4111-8111-111111111111" } });
  assert.deepEqual(fromEnv.sessionInferred, { id: "11111111-1111-4111-8111-111111111111", via: "env:CLAUDE_SESSION_ID" });

  const defaultResult = raw(["usage", "sample", "--client", "claude"]);
  assert.equal(defaultResult.status, 0, defaultResult.stderr);
  const defaulted = JSON.parse(defaultResult.stdout);
  assert.match(defaulted.mark, /^sample-\d{4}$/);
  assert.equal(defaultResult.stderr.trim(), "PATHOS warning: No milestone supplied; using " + defaulted.mark + ".");
  assert.equal(defaulted.milestoneDefaulted, true);

  const detected = ok(["usage", "sample", "--label", "etapa-5"], { env: { ...env, CLAUDECODE: "1" } });
  assert.equal(detected.clientInferred, "claude");
  assert.equal(detected.sessionInferred.via, "latest-transcript");

  const explicit = ok(["usage", "sample", "etapa-3", "--client", "claude", "--session", "11111111-1111-4111-8111-111111111111"]);
  assert.equal(explicit.sessionInferred, undefined);

  const clash = raw(["usage", "sample", "a", "--label", "b", "--client", "claude"]);
  assert.notEqual(clash.status, 0);
  assert.match(clash.stderr, /Give the milestone once/);

  rmSync(sessions, { recursive: true });
  const none = raw(["usage", "sample", "etapa-4", "--client", "claude"]);
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /Pass --session <id>/);
  assert.ok(base);
});

for (const fallback of [false, true]) {
  test(`read-only SQLite queues usage in ${fallback ? "the OS temp directory" : "the catalog"} until a committed write`, (t) => {
    const { base, raw, env } = sandbox(t);
    const temp = join(base, "temp");
    mkdirSync(temp);
    Object.assign(env, { TEMP: temp, TMP: temp, TMPDIR: temp });
    assert.equal(raw(["memory", "init", "demo"]).status, 0);
    const localPending = join(env.PATHOS_MEMORY_HOME, "pending");
    if (fallback) writeFileSync(localPending, "directory unavailable");
    const readonlyCode = `import { DatabaseSync } from 'node:sqlite';
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === 'BEGIN IMMEDIATE') exec.call(this, 'PRAGMA query_only=ON');
        return exec.call(this, sql);
      };`;
    const readonly = { env: { ...env, NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(readonlyCode) } };
    const session = "synthetic-session";
    const projects = join(env.CLAUDE_CONFIG_DIR, "projects");
    mkdirSync(projects, { recursive: true });
    const transcript = join(projects, session + ".jsonl");
    for (const [mark, tokens] of [["first", 12], ["second", 20]]) {
      writeFileSync(transcript, JSON.stringify({ type: "assistant", message: {
        id: "m1", model: "claude-test", usage: { input_tokens: tokens },
      } }) + "\n");
      const queued = raw(["usage", "sample", mark, "--client", "claude", "--session", session, "--transcript", transcript], readonly);
      assert.equal(queued.status, 0, queued.stderr);
      assert.equal(queued.stderr.trim(), "PATHOS warning: queued (catalog read-only for this user); merges on next write");
      assert.equal(JSON.parse(queued.stdout).queued, true);
    }

    const rejected = raw(["memory", "decide", "Blocked decision"], readonly);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stderr.trim(), "PATHOS error: Catalog is read-only for this user (sandbox?). Set PATHOS_MEMORY_HOME to a writable dir or run outside the sandbox.");
    const pending = fallback ? join(temp, readdirSync(temp).find((name) => name.startsWith("pathos-usage-"))) : localPending;
    const files = readdirSync(pending);
    assert.equal(files.length, 2);
    const retained = files.map((name) => [join(pending, name), readFileSync(join(pending, name), "utf8")]);
    for (const [, entry] of retained) assert.ok(!entry.includes(session) && !entry.includes(transcript));
    const marks = () => {
      const db = new DatabaseSync(join(env.PATHOS_MEMORY_HOME, "state.sqlite"), { readOnly: true });
      try {
        return db.prepare("SELECT mark FROM usage ORDER BY seq").all().map((row) => row.mark);
      } finally {
        db.close();
      }
    };
    assert.deepEqual(marks(), []);

    if (fallback) {
      const foreignEnv = { ...env, PATHOS_MEMORY_HOME: join(base, "other-catalog") };
      assert.equal(raw(["memory", "init", "demo"], { env: foreignEnv }).status, 0);
      assert.deepEqual(readdirSync(pending), files);
    }
    assert.equal(raw(["memory", "decide", "Save this", "--id", "one"]).status, 0);
    assert.deepEqual(marks(), ["first", "second"]);
    assert.deepEqual(readdirSync(pending), []);
    for (const [path, entry] of retained) writeFileSync(path, entry);
    assert.equal(raw(["memory", "decide", "Save another", "--id", "two"]).status, 0);
    assert.deepEqual(marks(), ["first", "second"]);
    assert.deepEqual(readdirSync(pending), []);
  });
}
