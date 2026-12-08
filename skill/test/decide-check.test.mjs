import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-decide-check-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "memory");
  const cwd = join(base, "project");
  const elsewhere = join(base, "elsewhere");
  mkdirSync(cwd);
  mkdirSync(elsewhere);
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: home,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  for (const name of [
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CODEX_THREAD_ID",
    "CODEX_SANDBOX",
    "ANTIGRAVITY_AGENT",
    "ANTIGRAVITY_CONVERSATION_ID",
  ]) {
    delete env[name];
  }
  const raw = (command, options = {}) =>
    spawnSync(node, [...nodeArgs, cli, ...command], {
      env: options.env ?? env,
      cwd: options.cwd ?? cwd,
      encoding: "utf8",
      ...options,
    });
  const run = (command, options = {}) => {
    const res = raw(command, options);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    return res.stdout.trim();
  };
  const json = (command, options = {}) => JSON.parse(run(command, options));
  return { base, home, cwd, elsewhere, env, raw, run, json };
}

test("decide --check validates command, --check-cwd, --user, and shows check in decisions and show", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  // Validation errors: empty, whitespace, missing value, > 500 chars, secret, --check-cwd without --check, --user + --check.
  for (const [args, pattern] of [
    [["memory", "decide", "Empty check", "--id", "bad-1", "--check", ""], /--check/],
    [["memory", "decide", "Space check", "--id", "bad-2", "--check", "   "], /--check/],
    [["memory", "decide", "Flag only", "--id", "bad-3", "--check"], /--check/],
    [["memory", "decide", "Too long", "--id", "bad-4", "--check", "x".repeat(501)], /500/],
    [["memory", "decide", "Secret cmd", "--id", "bad-5", "--check", "echo token=super-secret-value-12345"], /sensitive/],
    [["memory", "decide", "Cwd only", "--id", "bad-6", "--check-cwd", "sub"], /--check-cwd requires --check/],
    [["memory", "decide", "User check", "--user", "--id", "bad-7", "--check", "node -v"], /--user/],
  ]) {
    const res = box.raw(args);
    assert.notEqual(res.status, 0, "expected failure for: " + args.join(" "));
    assert.match(res.stderr, pattern);
    assert.doesNotMatch(res.stderr, /super-secret-value-12345/);
  }
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);

  // Boundary: exactly 500 chars is accepted.
  const exact500 = "node -e " + JSON.stringify("/* " + "a".repeat(500 - 16) + " */");
  assert.equal(exact500.length, 500);
  const saved500 = box.json(["memory", "decide", "Boundary 500", "--id", "len-500", "--check", exact500]);
  assert.equal(saved500.check.cmd, exact500);

  // Decision with --check and --check-cwd, plus one without check.
  const withCheck = box.json([
    "memory", "decide", "Keep docs synced", "--id", "docs-sync",
    "--check", "node -e \"process.exit(0)\"", "--check-cwd", "sub",
  ]);
  assert.deepEqual(withCheck.check, { cmd: 'node -e "process.exit(0)"', cwd: "sub" });

  box.json(["memory", "decide", "Prefer small PRs", "--id", "small-prs"]);

  // Plain text memory decisions shows one check line when present and none when absent.
  const plain = box.run(["memory", "decisions"]);
  assert.match(plain, /\[docs-sync\] Keep docs synced .*\n  check: node -e "process\.exit\(0\)" \(cwd: sub\)/);
  assert.doesNotMatch(plain, /\[small-prs\] Prefer small PRs .*\n  check:/);

  // JSON memory decisions and memory show include check.
  const listed = box.json(["memory", "decisions", "--json"]);
  const docsEntry = listed.decisions.find((d) => d.id === "docs-sync");
  const prEntry = listed.decisions.find((d) => d.id === "small-prs");
  assert.deepEqual(docsEntry.check, { cmd: 'node -e "process.exit(0)"', cwd: "sub" });
  assert.equal(prEntry.check, undefined);

  const shown = box.json(["memory", "show", "docs-sync"]);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0].check, { cmd: 'node -e "process.exit(0)"', cwd: "sub" });
});

test("memory checks runs pass, fail with output tail, unchecked, exit codes, and --check-cwd", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  const subDir = join(box.cwd, "packages", "sub");
  mkdirSync(subDir, { recursive: true });
  writeFileSync(join(subDir, "marker.txt"), "present\n");

  // 1. Passing check running in --check-cwd relative to project root.
  box.json([
    "memory", "decide", "Subdir marker must exist", "--id", "rule-pass",
    "--check", "node -e \"const fs=require('node:fs'); if(!fs.existsSync('marker.txt')) process.exit(2)\"",
    "--check-cwd", "packages/sub",
  ]);

  // 2. Unchecked decision (must not count as pass/fail and must not fail exit code).
  box.json(["memory", "decide", "Write clear commit messages", "--id", "rule-none"]);

  // Passing + unchecked -> exit 0.
  const okRes = box.raw(["memory", "checks"]);
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /✔ \[rule-pass\] Subdir marker must exist \(respeitada/);
  assert.match(okRes.stdout, /— \[rule-none\] Write clear commit messages \(sem checagem\)/);
  assert.match(okRes.stdout, /1 respeitadas, 0 violadas, 0 timeout, 1 sem checagem/);

  const okJson = box.json(["memory", "checks", "--json"]);
  assert.equal(okJson.schema, "pathos-memory-checks-v1");
  assert.equal(okJson.project, "alpha");
  assert.equal(okJson.ok, true);
  assert.deepEqual(okJson.summary, { total: 2, checked: 1, passed: 1, failed: 0, timedOut: 0, unchecked: 1 });
  const passItem = okJson.results.find((r) => r.id === "rule-pass");
  assert.equal(realpathSync(passItem.cwd), realpathSync(subDir));

  // 3. Add failing check with multi-line output -> exit 1 + last lines shown.
  box.json([
    "memory", "decide", "No broken invariant", "--id", "rule-fail",
    "--check", "node -e \"console.log('line-1'); console.error('invariant broken here'); process.exit(3)\"",
  ]);

  const failRes = box.raw(["memory", "checks"]);
  assert.equal(failRes.status, 1);
  assert.match(failRes.stdout, /✔ \[rule-pass\]/);
  assert.match(failRes.stdout, /✖ \[rule-fail\] No broken invariant \(violada, exit 3/);
  assert.match(failRes.stdout, /invariant broken here/);
  assert.match(failRes.stdout, /— \[rule-none\]/);

  const failJsonRes = box.raw(["memory", "checks", "--json"]);
  assert.equal(failJsonRes.status, 1);
  const failJson = JSON.parse(failJsonRes.stdout);
  assert.equal(failJson.schema, "pathos-memory-checks-v1");
  assert.equal(failJson.ok, false);
  assert.deepEqual(failJson.summary, { total: 3, checked: 2, passed: 1, failed: 1, timedOut: 0, unchecked: 1 });
  const failItem = failJson.results.find((r) => r.id === "rule-fail");
  assert.equal(failItem.status, "fail");
  assert.equal(failItem.exitCode, 3);
  assert.ok(failItem.output.some((l) => l.includes("invariant broken here")));

  // --id filters to a single decision (passing -> exit 0; failing -> exit 1; unchecked -> exit 0).
  assert.equal(box.raw(["memory", "checks", "--id", "rule-pass"]).status, 0);
  assert.equal(box.raw(["memory", "checks", "--id", "rule-none"]).status, 0);
  assert.equal(box.raw(["memory", "checks", "--id", "rule-fail"]).status, 1);
});

test("memory checks enforces timeout, kills child process, and exits 1", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  box.json([
    "memory", "decide", "Never hang", "--id", "rule-hang",
    "--check", "node -e \"console.log('starting slow work'); setTimeout(() => {}, 15000)\"",
  ]);

  const started = Date.now();
  const res = box.raw(["memory", "checks", "--timeout", "0.5"]);
  const elapsed = Date.now() - started;

  assert.equal(res.status, 1);
  assert.ok(elapsed < 8000, `expected timeout well under 8s, took ${elapsed}ms`);
  assert.match(res.stdout, /⏱ \[rule-hang\] Never hang \(timeout 0\.5s\)/);

  const jsonRes = box.raw(["memory", "checks", "--timeout", "0.4", "--json"]);
  assert.equal(jsonRes.status, 1);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.summary.timedOut, 1);
  assert.equal(parsed.results[0].status, "timeout");
  assert.equal(parsed.results[0].exitCode, null);

  // Invalid timeout values rejected.
  for (const bad of ["0", "-2", "abc"]) {
    const r = box.raw(["memory", "checks", "--timeout", bad]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--timeout/);
  }
});

test("--supersedes inherits or swaps checks and superseded decisions never run", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  const touchedOld = join(box.cwd, "old-ran.txt");
  const touchedNew = join(box.cwd, "new-ran.txt");
  const writeCmd = (name) => `node -e "require('node:fs').writeFileSync('${name}', '1')"`;

  // Original decision with check and cwd.
  const subDir = join(box.cwd, "sub");
  mkdirSync(subDir);
  box.json([
    "memory", "decide", "Rule v1", "--id", "evolving",
    "--check", writeCmd("old-ran.txt"), "--check-cwd", "sub",
  ]);

  // Supersede WITHOUT --check inherits both cmd and cwd.
  const v2 = box.json(["memory", "decide", "Rule v2", "--supersedes", "evolving"]);
  assert.deepEqual(v2.check, { cmd: writeCmd("old-ran.txt"), cwd: "sub" });

  // Supersede WITH new --check swaps command (old check must never run).
  const v3 = box.json([
    "memory", "decide", "Rule v3", "--supersedes", "evolving",
    "--check", writeCmd("new-ran.txt"),
  ]);
  assert.deepEqual(v3.check, { cmd: writeCmd("new-ran.txt") });

  // Second decision converted to idea (state=superseded) must never run.
  const touchedIdea = join(box.cwd, "idea-ran.txt");
  box.json([
    "memory", "decide", "Old idea rule", "--id", "demoted",
    "--check", writeCmd("idea-ran.txt"),
  ]);
  box.json(["memory", "idea", "--from-decision", "demoted"]);

  const res = box.raw(["memory", "checks", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.deepEqual(parsed.results.map((r) => r.id), ["evolving"]);
  assert.equal(existsSync(touchedNew), true);
  assert.equal(existsSync(join(subDir, "old-ran.txt")), false);
  assert.equal(existsSync(touchedOld), false);
  assert.equal(existsSync(touchedIdea), false);

  // memory show preserves check history across revisions.
  const history = box.json(["memory", "show", "evolving"]);
  assert.equal(history.length, 3);
  assert.equal(history[0].check.cwd, "sub");
  assert.equal(history[1].check.cwd, "sub");
  assert.equal(history[2].check.cmd, writeCmd("new-ran.txt"));
  assert.equal(history[2].check.cwd, undefined);
});

test("security: --dry-run does not execute, cross-project checks require --project, and secrets are redacted", (t) => {
  const box = sandbox(t);
  const projA = join(box.base, "proj-a");
  const projB = join(box.base, "proj-b");
  mkdirSync(projA);
  mkdirSync(projB);
  box.json(["memory", "init", "alpha"], { cwd: projA });
  box.json(["memory", "init", "beta"], { cwd: projB });

  // Unenrolled cwd fails closed without running anything.
  const unenrolled = box.raw(["memory", "checks"], { cwd: box.elsewhere });
  assert.notEqual(unenrolled.status, 0);
  assert.match(unenrolled.stderr, /not enrolled/i);

  // Side-effect check in alpha.
  const sideEffectA = join(projA, "ran-a.txt");
  box.json([
    "memory", "decide", "Alpha check", "--id", "alpha-rule",
    "--check", "node -e \"require('node:fs').writeFileSync('ran-a.txt', '1')\"",
  ], { cwd: projA });

  // Side-effect check in beta.
  const sideEffectB = join(projB, "ran-b.txt");
  box.json([
    "memory", "decide", "Beta check", "--id", "beta-rule",
    "--check", "node -e \"require('node:fs').writeFileSync('ran-b.txt', '1')\"",
  ], { cwd: projB });

  // --dry-run prints command + cwd and NEVER runs the command.
  const dry = box.raw(["memory", "checks", "--dry-run"], { cwd: projA });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /PATHOS checks \(dry-run\) · alpha/);
  assert.match(dry.stdout, /cmd: node -e/);
  assert.match(dry.stdout, /cwd:/);
  assert.equal(existsSync(sideEffectA), false, "dry-run must not execute command");

  const dryJson = box.json(["memory", "checks", "--dry-run", "--json"], { cwd: projA });
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.ok, true);
  assert.equal(dryJson.results[0].status, "dry-run");
  assert.equal(existsSync(sideEffectA), false);

  // Running checks in alpha NEVER runs beta's checks.
  const runA = box.raw(["memory", "checks"], { cwd: projA });
  assert.equal(runA.status, 0, runA.stderr);
  assert.equal(existsSync(sideEffectA), true);
  assert.equal(existsSync(sideEffectB), false, "beta check must not run from alpha");

  // Targeting beta's decision by --id from alpha without --project is refused.
  const crossRefused = box.raw(["memory", "checks", "--id", "beta-rule"], { cwd: projA });
  assert.notEqual(crossRefused.status, 0);
  assert.match(crossRefused.stderr, /--project beta/);
  assert.equal(existsSync(sideEffectB), false);

  // Explicit --project beta from elsewhere runs beta's check inside beta's workspace root.
  const explicitBeta = box.raw(["memory", "checks", "--project", "beta"], { cwd: box.elsewhere });
  assert.equal(explicitBeta.status, 0, explicitBeta.stderr);
  assert.equal(existsSync(sideEffectB), true, "explicit --project beta should run in beta root");

  // Secret redaction in check failure output (both text and JSON).
  writeFileSync(join(projA, "leak.mjs"), [
    "console.error('k=AIzaSyFakeSecretKey000000000000000');",
    "console.error('Bearer SuperSecretBearerToken999');",
    "console.error('MY_API_KEY=topsecret42');",
    "process.exit(1);",
  ].join("\n"));
  box.json([
    "memory", "decide", "Redact leaked secrets", "--id", "secret-leak",
    "--check", "node leak.mjs",
  ], { cwd: projA });

  const leakText = box.raw(["memory", "checks", "--id", "secret-leak"], { cwd: projA });
  assert.equal(leakText.status, 1);
  assert.doesNotMatch(leakText.stdout, /AIzaSyFakeSecretKey/);
  assert.doesNotMatch(leakText.stdout, /SuperSecretBearerToken999/);
  assert.doesNotMatch(leakText.stdout, /topsecret42/);
  assert.match(leakText.stdout, /\[REDACTED\]/);

  const leakJsonRes = box.raw(["memory", "checks", "--id", "secret-leak", "--json"], { cwd: projA });
  assert.equal(leakJsonRes.status, 1);
  assert.doesNotMatch(leakJsonRes.stdout, /AIzaSyFakeSecretKey|SuperSecretBearerToken999|topsecret42/);
  const leakJson = JSON.parse(leakJsonRes.stdout);
  assert.deepEqual(leakJson.results[0].output, [
    "k=[REDACTED]",
    "Bearer [REDACTED]",
    "MY_API_KEY=[REDACTED]",
  ]);
});

test("memory checks supports --help, -h, and rejects unknown flags", (t) => {
  const box = sandbox(t);
  for (const flag of ["--help", "-h"]) {
    const res = box.raw(["memory", "checks", flag], { cwd: box.elsewhere });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^Usage:\n  pathos memory checks \[--project <slug>\]/);
    assert.match(res.stdout, /\nExample:\n  pathos memory checks/);
    assert.ok(!res.stdout.includes("pathos handoff --write"), "root help must not leak");
  }

  const badFlag = box.raw(["memory", "checks", "--bogus"], { cwd: box.elsewhere });
  assert.notEqual(badFlag.status, 0);
  assert.match(badFlag.stderr, /--bogus/);
  assert.match(badFlag.stderr, /Usage:/);
});
