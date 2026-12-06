import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const args = ["--disable-warning=ExperimentalWarning"];
const asyncExec = promisify(execFile);

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-memory-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const home = join(base, "memory");
  const env = { ...process.env, PATHOS_MEMORY_HOME: home };
  const raw = (command, options = {}) => spawnSync(node, [...args, cli, ...command], {
    env, cwd, encoding: "utf8", ...options,
  });
  function run(command, value, options) {
    const result = raw(command, { input: value === undefined ? undefined : JSON.stringify(value), ...options });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const json = (...params) => JSON.parse(run(...params));
  return { cwd, base, home, env, raw, run, json, record: (e, options) => json(["memory", "record", "--file", "-"], e, options) };
}

const decision = (id, title = id, rest = {}) => ({ id, title, kind: "decision", state: "approved", origin: "codex", ...rest });
const proof = (state = "pass", rest = {}) => ({
  id: "export-clip", kind: "test", state, origin: "codex", scope: "main", environment: "synthetic",
  build: "deadbeef", title: "Exportou o clipe", detail: "MP4 reproduziu", evidence: { label: "clip.log", path: "proof.log" }, ...rest,
});

test("portable checkpoint, revision graph, independent environments, fail-closed export", (t) => {
  const box = sandbox(t);
  assert.equal(box.run(["memory", "resume"]), "");
  writeFileSync(join(box.cwd, "PATHOS.md"), "Manual remains manual.");
  writeFileSync(join(box.cwd, "proof.log"), "Fixture complete.");
  box.json(["memory", "init", "fixture-project"]);
  assert.equal(box.json(["memory", "show", "existing-pathos"])[0].state, "unverified");
  const original = box.record(proof());
  assert.equal(box.record(proof()).revision, original.revision);
  const regression = box.record(proof("fail", { build: "feedface", detail: "Faltou o áudio", parents: [original.revision] }));
  const pending = box.record(proof("pending", { environment: "beta", build: "", detail: "", evidence: {} }));
  assert.notEqual(regression.revision, pending.revision);
  assert.equal(box.json(["memory", "show", "export-clip"])[0].evidence.status, "available");
  const conflict = box.record(proof("pass", { origin: "claude", build: "ffcc00", parents: [original.revision] }));
  assert.match(box.run(["memory", "resume"]), /conflito/u);
  box.json(["memory", "resolve", "export-clip", "--keep", regression.revision, "--origin", "codex"]);
  const resume = box.run(["memory", "resume"]);
  assert.match(resume, /main\/synthetic\] fail.*Faltou o áudio/u);
  assert.match(resume, /main\/beta\] pending/u);
  assert.doesNotMatch(resume, new RegExp(conflict.build));
  const rejected = box.raw(["memory", "record", "--file", "-"], { input: JSON.stringify(decision("bad", "token=fixture-only-secret")) });
  assert.notEqual(rejected.status, 0);
  assert.doesNotMatch(rejected.stderr, /fixture-only-secret/);
  box.record(decision("doc", "Arquivo /Users/example/private/log e D:\\Private\\audit.log"));
  const rejectedParent = box.raw(["memory", "record", "--file", "-"], { input: JSON.stringify(proof("pass", { scope: "other", parents: [original.revision] })) });
  assert.notEqual(rejectedParent.status, 0);
  const bundle = box.run(["memory", "export"]);
  assert.doesNotMatch(bundle, /Users|Private|proof\.log|fixture-only-secret/);
  const path = join(box.base, "portable.json");
  box.json(["memory", "export", "--out", path, "--reviewed"]);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), JSON.parse(bundle));
  const target = sandbox(t);
  target.json(["memory", "init", "fixture-project"]);
  assert.ok(target.json(["memory", "import", "--file", path]).added > 0);
  assert.equal(target.json(["memory", "import", "--file", path]).added, 0);
  assert.equal(target.json(["memory", "show", "export-clip"])[0].evidence.status, "unavailable");
  const invalid = JSON.parse(bundle);
  invalid.events.push({ ...decision("invalid"), revision: randomUUID(), at: new Date().toISOString(), parents: [randomUUID()] });
  const other = sandbox(t);
  other.json(["memory", "init", "fixture-project"]);
  assert.notEqual(other.raw(["memory", "import", "--file", "-"], { input: JSON.stringify(invalid) }).status, 0);
  assert.deepEqual(other.json(["memory", "status"]).records, []);
});

test("git worktrees share a project, concurrent commits survive, usage deltas stay within a session", async (t) => {
  const box = sandbox(t);
  const git = (params) => execFileSync("git", params, { cwd: box.cwd, stdio: "ignore" });
  git(["init"]);
  git(["-c", "user.name=PATHOS Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "Fixture"]);
  box.json(["memory", "init", "shared"]);
  const worktree = join(box.base, "linked");
  git(["worktree", "add", "-b", "other", worktree]);
  assert.equal(box.json(["memory", "status"], undefined, { cwd: worktree }).project, "shared");
  await Promise.all(Array.from({ length: 6 }, (_, i) => {
    const file = join(box.base, "event-" + i + ".json");
    writeFileSync(file, JSON.stringify(decision("event-" + i)));
    return asyncExec(node, [...args, cli, "memory", "record", "--file", file], { cwd: i % 2 ? worktree : box.cwd, env: box.env });
  }));
  assert.equal(box.json(["memory", "status"]).records.length, 6);
  const usage = (name, sessionId, totalTokens) => box.json(
    ["usage", "mark", name, "--file", "-"], { sessionId, totalTokens, cacheReadTokens: totalTokens - 2, totalCost: totalTokens / 100 },
  );
  assert.equal(usage("open", "synthetic-one", 100).delta, null);
  assert.deepEqual(usage("close", "synthetic-one", 140).delta, { totalTokens: 40, cacheReadTokens: 40, estimatedUsd: 0.3999999999999999 });
  assert.equal(usage("other", "synthetic-two", 500).delta, null);
  assert.equal(usage("other", "synthetic-two", 500).unchanged, true);
  assert.equal(box.json(["usage", "report"]).length, 3);
});

test("resume and hook contracts, UTF-8 byte budget and unenrolled project", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "hook-test"]);
  box.record(decision("sentinel", "Marcador compartilhado 42"));
  const send = (client, event, cwd = box.cwd) => execFileSync(node, [...args, hook, client], {
    env: box.env, encoding: "utf8", input: JSON.stringify({ cwd, hook_event_name: event }),
  });
  assert.match(JSON.parse(send("codex", "SessionStart")).hookSpecificOutput.additionalContext, /Marcador compartilhado 42/);
  assert.match(JSON.parse(send("claude", "SessionStart")).hookSpecificOutput.additionalContext, /Marcador compartilhado 42/);
  assert.match(JSON.parse(send("antigravity", "SessionStart")).injectSteps[0].systemMessage.systemMessage, /Marcador compartilhado 42/);
  assert.match(send("claude", "PreCompact"), /Preserve approved decisions/);
  assert.equal(JSON.parse(send("antigravity", "Stop")).decision, "stop");
  assert.equal(send("codex", "SessionStart", box.base), "");
  for (let i = 0; i < 16; i++) box.record(decision("long-" + i, "Long entry " + i, { detail: "ç".repeat(580) }));
  const resume = box.run(["memory", "resume"]);
  assert.ok(Buffer.byteLength(resume, "utf8") <= 8192);
  assert.match(resume, /pathos memory show <id>/);
});
