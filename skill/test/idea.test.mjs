import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { activeDecisionsNotice } from "../bin/memory.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-idea-"));
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  const home = join(base, "memory");
  process.env.PATHOS_MEMORY_HOME = home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
    rmSync(base, { recursive: true, force: true });
  });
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
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  const json = (command, options = {}) => JSON.parse(run(command, options));
  const sendHook = (client, payload, options = {}) =>
    execFileSync(node, [...nodeArgs, hook, client], {
      env: options.env ?? env,
      encoding: "utf8",
      input: JSON.stringify(payload),
    });
  const setAt = (revision, at) => {
    const db = new DatabaseSync(join(home, "state.sqlite"));
    try {
      const row = db.prepare("SELECT payload FROM events WHERE revision=?").get(revision);
      const payload = JSON.parse(row.payload);
      db.prepare("UPDATE events SET payload=? WHERE revision=?").run(JSON.stringify({ ...payload, at }), revision);
    } finally {
      db.close();
    }
  };
  return { base, home, cwd, elsewhere, env, raw, run, json, sendHook, setAt };
}

test("ideas handles empty catalog without creating state.sqlite and fails closed on unenrolled or unknown project", (t) => {
  const box = sandbox(t);

  const allJson = box.json(["memory", "ideas", "--all", "--json"], { cwd: box.elsewhere });
  assert.deepEqual(allJson, { scope: "all", ideas: [] });
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const allText = box.run(["memory", "ideas", "--all"], { cwd: box.elsewhere });
  assert.equal(allText, "");
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const unenrolledList = box.raw(["memory", "ideas"], { cwd: box.elsewhere });
  assert.notEqual(unenrolledList.status, 0);
  assert.match(unenrolledList.stderr, /not enrolled/i);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const unenrolledAdd = box.raw(["memory", "idea", "Wait for later"], { cwd: box.elsewhere });
  assert.notEqual(unenrolledAdd.status, 0);
  assert.match(unenrolledAdd.stderr, /not enrolled/i);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const unknown = box.raw(["memory", "ideas", "--project", "ghost"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown project: ghost/);
});

test("memory idea stores kind=idea, stays out of decisions/hooks/resume, and memory ideas lists across projects", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "proj-a"]);
  const projB = join(box.base, "proj-b");
  mkdirSync(projB);
  box.json(["memory", "init", "proj-b"], { cwd: projB });

  // Active decision stays separate from ideas.
  box.json(["memory", "decide", "Keep SQLite local", "--id", "keep-sqlite", "--client", "codex"]);

  const i1 = box.json(["memory", "idea", "Add offline dashboard export", "--id", "offline-export", "--client", "codex"]);
  assert.equal(i1.kind, "idea");
  assert.equal(i1.state, "open");
  assert.equal(i1.id, "offline-export");
  assert.equal(i1.origin, "codex");

  const i2 = box.json(["memory", "idea", "Explore voice mode later", "--project", "proj-b", "--client", "claude"], {
    cwd: box.elsewhere,
  });
  assert.equal(i2.kind, "idea");
  assert.match(i2.id, /^explore-voice-mode-later-[a-f0-9]{6}$/);

  const longText = "Build a visual timeline comparing multi-agent round costs against token quotas across every local client " +
    "so future sessions can spot silent budget drift before hitting any hard account cap.";
  const i3 = box.json(["memory", "idea", longText, "--id", "budget-timeline"]);
  assert.ok(i3.title.length <= 170);
  assert.ok(i3.detail.length > 0);
  assert.equal((i3.title + " " + i3.detail).replace(/\s+/g, " ").trim(), longText);

  box.setAt(i1.revision, "2026-12-05T10:00:00.000Z");
  box.setAt(i2.revision, "2026-12-06T10:00:00.000Z");
  box.setAt(i3.revision, "2026-12-07T10:00:00.000Z");

  // Secrets and inverted positional args are rejected.
  const secretFail = box.raw(["memory", "idea", "token=super-secret-value-12345"]);
  assert.notEqual(secretFail.status, 0);
  assert.doesNotMatch(secretFail.stderr, /super-secret-value-12345/);

  const inverted = box.raw(["memory", "idea", "minha-ideia", "texto da ideia"]);
  assert.notEqual(inverted.status, 0);
  assert.equal(inverted.stderr.trim(), 'PATHOS error: use pathos memory idea "texto da ideia" --id minha-ideia');

  // Ideas do NOT appear in memory decisions, activeDecisionsNotice, memory resume, SessionStart, or PreCompact.
  const decJson = box.json(["memory", "decisions", "--json"]);
  assert.deepEqual(decJson.decisions.map((d) => d.id), ["keep-sqlite"]);
  const decPlain = box.run(["memory", "decisions"]);
  assert.doesNotMatch(decPlain, /offline-export|budget-timeline|Add offline dashboard/);

  const notice = activeDecisionsNotice(box.cwd);
  assert.match(notice.text, /keep-sqlite/);
  assert.doesNotMatch(notice.text, /offline-export|budget-timeline|Add offline dashboard/);

  const resumeText = box.run(["memory", "resume"]);
  assert.doesNotMatch(resumeText, /offline-export|budget-timeline|Add offline dashboard/);

  for (const client of ["claude", "codex", "antigravity"]) {
    const out = JSON.parse(box.sendHook(client, {
      hook_event_name: "SessionStart", session_id: "s-" + client, conversationId: "s-" + client, source: "startup", cwd: box.cwd,
    }));
    const ctx = client === "antigravity"
      ? out.injectSteps[0].systemMessage.systemMessage
      : out.hookSpecificOutput.additionalContext;
    assert.match(ctx, /keep-sqlite/);
    assert.doesNotMatch(ctx, /offline-export|budget-timeline|Add offline dashboard/);
  }
  const preCompact = box.sendHook("claude", { hook_event_name: "PreCompact", session_id: "pc-idea", cwd: box.cwd });
  assert.doesNotMatch(preCompact, /offline-export|budget-timeline|Add offline dashboard/);

  // memory ideas lists project-scoped and --all newest first in both plain text and JSON.
  const projAJson = box.json(["memory", "ideas", "--json"]);
  assert.equal(projAJson.scope, "project");
  assert.equal(projAJson.project, "proj-a");
  assert.deepEqual(projAJson.ideas.map((i) => i.id), ["budget-timeline", "offline-export"]);

  const projBPlain = box.run(["memory", "ideas", "--project", "proj-b"], { cwd: box.elsewhere });
  assert.match(projBPlain, /Explore voice mode later \(\d{4}-\d{2}-\d{2}, claude\)/);
  assert.doesNotMatch(projBPlain, /offline-export/);

  const allJson = box.json(["memory", "ideas", "--all", "--json"], { cwd: box.elsewhere });
  assert.equal(allJson.scope, "all");
  assert.equal(allJson.project, undefined);
  assert.deepEqual(allJson.ideas.map((i) => [i.project, i.id]), [
    ["proj-a", "budget-timeline"],
    ["proj-b", i2.id],
    ["proj-a", "offline-export"],
  ]);

  const allPlain = box.run(["memory", "ideas", "--all"], { cwd: box.elsewhere });
  assert.match(allPlain, /\[budget-timeline\].*\(2026-12-07, proj-a, cli\)/);
  assert.match(allPlain, /\[offline-export\].*\(2026-12-05, proj-a, codex\)/);

  assert.notEqual(box.raw(["memory", "ideas", "--all", "--project", "proj-a"]).status, 0);

  // Export/import round-trips kind: "idea".
  const bundle = box.json(["memory", "export"]);
  assert.ok(bundle.events.some((e) => e.kind === "idea" && e.id === "offline-export"));
  const copy = sandbox(t);
  copy.json(["memory", "init", "proj-a"]);
  const bundlePath = join(copy.base, "bundle.json");
  writeFileSync(bundlePath, JSON.stringify(bundle));
  copy.json(["memory", "import", "--file", bundlePath]);
  assert.deepEqual(copy.json(["memory", "ideas", "--json"]).ideas.map((i) => i.id), ["budget-timeline", "offline-export"]);
});

test("memory idea --from-decision converts decision to idea and supersedes the decision", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "conv-proj"]);

  box.json(["memory", "decide", "Maybe build a browser extension", "--id", "browser-ext", "--client", "codex"]);
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 1);

  const converted = box.json(["memory", "idea", "--from-decision", "browser-ext", "--client", "claude"]);
  assert.equal(converted.kind, "idea");
  assert.equal(converted.state, "open");
  assert.equal(converted.id, "browser-ext");
  assert.equal(converted.title, "Maybe build a browser extension");
  assert.equal(converted.fromDecision.id, "browser-ext");
  assert.equal(converted.fromDecision.state, "superseded");

  // Decision is gone from decisions, activeDecisionsNotice, resume, and SessionStart.
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);
  assert.equal(box.run(["memory", "decisions"]), "");
  assert.equal(activeDecisionsNotice(box.cwd).text, "");
  assert.doesNotMatch(box.run(["memory", "resume"]), /browser-ext/);
  assert.equal(box.sendHook("claude", { hook_event_name: "SessionStart", session_id: "s1", source: "startup", cwd: box.cwd }), "");

  // Idea is present in memory ideas.
  const ideas = box.json(["memory", "ideas", "--json"]).ideas;
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].id, "browser-ext");
  assert.equal(ideas[0].title, "Maybe build a browser extension");

  // Re-converting the already-superseded decision or combining positional text fails cleanly.
  assert.notEqual(box.raw(["memory", "idea", "--from-decision", "browser-ext"]).status, 0);
  assert.notEqual(box.raw(["memory", "idea", "Extra text", "--from-decision", "browser-ext"]).status, 0);
  assert.notEqual(box.raw(["memory", "idea", "--from-decision", "missing-id"]).status, 0);
});
