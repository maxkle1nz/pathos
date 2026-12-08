import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { activeDecisionsNotice, rotationPendingNotice, runMemory } from "../bin/memory.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

function cleanClientEnv(extra = {}) {
  const env = { ...process.env };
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
  return { ...env, ...extra };
}

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-decisions-"));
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
  const env = cleanClientEnv({
    PATHOS_MEMORY_HOME: home,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  });
  const raw = (command, options = {}) => spawnSync(node, [...nodeArgs, cli, ...command], {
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
  const sendHook = (client, payload, options = {}) => execFileSync(node, [...nodeArgs, hook, client], {
    env: options.env ?? env,
    encoding: "utf8",
    input: JSON.stringify(payload),
  });
  return { base, home, cwd, elsewhere, env, raw, run, json, sendHook };
}

test("decide -> decisions, title split, guards, origin detection, and --supersedes", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  // Origin detection: cli fallback, claude, codex, antigravity, and explicit --client.
  const dCli = box.json(["memory", "decide", "Use SQLite locally", "--id", "db-local"]);
  assert.equal(dCli.origin, "cli");
  assert.equal(dCli.kind, "decision");
  assert.equal(dCli.state, "approved");

  const dClaude = box.json(["memory", "decide", "Keep hooks advisory"], {
    env: cleanClientEnv({ PATHOS_MEMORY_HOME: box.home, CLAUDECODE: "1" }),
  });
  assert.equal(dClaude.origin, "claude");
  assert.match(dClaude.id, /^keep-hooks-advisory-[a-f0-9]{6}$/);

  const dCodex = box.json(["memory", "decide", "Prefer small diffs"], {
    env: cleanClientEnv({ PATHOS_MEMORY_HOME: box.home, CODEX_THREAD_ID: "thread-1" }),
  });
  assert.equal(dCodex.origin, "codex");

  const dAg = box.json(["memory", "decide", "Verify runtime output"], {
    env: cleanClientEnv({ PATHOS_MEMORY_HOME: box.home, ANTIGRAVITY_AGENT: "1" }),
  });
  assert.equal(dAg.origin, "antigravity");

  // Long text > 170 chars moves overflow to detail; secrets rejected.
  const longText = "Always validate exported bundles across hosts before trusting imported history because " +
    "revisions from older CLIs must keep the exact existing schema and never invent unknown states or kinds.";
  const dLong = box.json(["memory", "decide", longText, "--id", "long-rule", "--client", "codex"]);
  assert.ok(dLong.title.length <= 170);
  assert.ok(dLong.detail.length > 0);
  assert.equal((dLong.title + " " + dLong.detail).replace(/\s+/g, " ").trim(), longText);

  const secretFail = box.raw(["memory", "decide", "token=super-secret-value-12345"]);
  assert.notEqual(secretFail.status, 0);
  assert.doesNotMatch(secretFail.stderr, /super-secret-value-12345/);

  // Plain text and JSON listing.
  const plain = box.run(["memory", "decisions"]);
  assert.match(plain, /^\[long-rule\] .+ \(\d{4}-\d{2}-\d{2}, codex\)/m);
  assert.match(plain, /\[db-local\] Use SQLite locally \(\d{4}-\d{2}-\d{2}, cli\)/);
  const listed = box.json(["memory", "decisions", "--json"]);
  assert.equal(listed.project, "alpha");
  assert.equal(listed.decisions.length, 5);

  // Supersede writes a new revision of the SAME id (no new states) and preserves history.
  const replaced = box.json(["memory", "decide", "Use SQLite with WAL", "--supersedes", "db-local", "--client", "claude"]);
  assert.equal(replaced.id, "db-local");
  assert.equal(replaced.state, "approved");
  assert.deepEqual(replaced.parents, [dCli.revision]);

  const afterText = box.run(["memory", "decisions"]);
  assert.match(afterText, /\[db-local\] Use SQLite with WAL/);
  assert.doesNotMatch(afterText, /Use SQLite locally/);
  const history = box.json(["memory", "show", "db-local"]);
  assert.equal(history.length, 2);
  assert.equal(history[0].title, "Use SQLite locally");
  assert.equal(history[1].title, "Use SQLite with WAL");

  // Superseding a missing decision in target scope fails.
  assert.notEqual(box.raw(["memory", "decide", "Nope", "--supersedes", "missing-id"]).status, 0);
});

test("conflicted decisions are not listed or injected and resolve restores them", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "conflict-proj"]);

  const base = box.json(["memory", "decide", "Original choice", "--id", "conf-dec"]);
  const branchA = box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "conf-dec", kind: "decision", state: "approved", origin: "codex", title: "Option A", parents: [base.revision] }),
  });
  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "conf-dec", kind: "decision", state: "approved", origin: "claude", title: "Option B", parents: [base.revision] }),
  });

  // Neither decisions listing nor hook Active Decisions notice includes the conflicted decision.
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);
  assert.equal(box.run(["memory", "decisions"]), "");
  const notice = activeDecisionsNotice(box.cwd);
  assert.equal(notice.text, "");

  // SessionStart omits Active Decisions while resume() still surfaces the conflict line.
  const startOut = JSON.parse(box.sendHook("codex", {
    hook_event_name: "SessionStart", session_id: "s-conf", source: "startup", cwd: box.cwd,
  })).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(startOut, /# PATHOS · Active Decisions/);
  assert.doesNotMatch(startOut, /Option A|Option B/);
  assert.match(startOut, /conf-dec.*conflito entre 2 revisões/);

  // Resolving restores the decision to activeDecisions and hooks.
  box.json(["memory", "resolve", "conf-dec", "--keep", branchA.revision, "--origin", "codex"]);
  assert.deepEqual(box.json(["memory", "decisions", "--json"]).decisions.map((d) => d.title), ["Option A"]);
  assert.match(activeDecisionsNotice(box.cwd).text, /- \[conf-dec\] \(conflict-proj\) Option A/);
});

test("PATHOS USER (_user) scope: visible everywhere, init _user refused, fail closed on unenrolled cwd, --all ordering", (t) => {
  const box = sandbox(t);

  // init _user must be refused without creating state.sqlite.
  const initUser = box.raw(["memory", "init", "_user"]);
  assert.notEqual(initUser.status, 0);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  // decide on a fresh store must fail closed with the exact "not enrolled" message and create no state.sqlite.
  const freshDecide = box.raw(["memory", "decide", "No fallback"], { cwd: box.elsewhere });
  assert.notEqual(freshDecide.status, 0);
  assert.match(freshDecide.stderr, /not enrolled for this folder\. Pass --project <slug>/);
  assert.match(freshDecide.stderr, /pathos memory init <slug> \(add --attach/);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  // Fail closed when cwd is unenrolled and neither --user nor --project is given.
  assert.notEqual(box.raw(["memory", "decisions"], { cwd: box.elsewhere }).status, 0);
  assert.notEqual(box.raw(["memory", "decisions", "--all"], { cwd: box.elsewhere }).status, 0);

  // --user works from an unenrolled cwd (with flag before or after positional text).
  const u1 = box.json(["memory", "decide", "--user", "Always write Conventional Commits", "--id", "conv-commits"], {
    cwd: box.elsewhere,
  });
  assert.equal(u1.id, "conv-commits");
  const uList = box.run(["memory", "decisions", "--user"], { cwd: box.elsewhere });
  assert.match(uList, /\[conv-commits\] Always write Conventional Commits/);

  // Enroll project and check _user is excluded from unenrolled status projects listing.
  box.json(["memory", "init", "proj-a"]);
  const unenrolledStatus = box.json(["memory", "status"], { cwd: box.elsewhere });
  assert.equal(unenrolledStatus.enrolled, false);
  assert.deepEqual(unenrolledStatus.projects, ["proj-a"]);

  const db = new DatabaseSync(join(box.home, "state.sqlite"), { readOnly: true });
  try {
    const userRow = db.prepare("SELECT slug, locator FROM projects WHERE slug='_user'").get();
    assert.deepEqual({ ...userRow }, { slug: "_user", locator: "pathos:user" });
  } finally {
    db.close();
  }

  // Interleaved timestamps: --all orders project + _user newest first.
  const p1 = box.json(["memory", "decide", "Project rule 1", "--id", "p1"]);
  const u2 = box.json(["memory", "decide", "User rule 2", "--user", "--id", "u2"], { cwd: box.elsewhere });
  const p2 = box.json(["memory", "decide", "Project rule 2", "--id", "p2"]);
  const allJson = box.json(["memory", "decisions", "--all", "--json"]);
  assert.deepEqual(allJson.decisions.map((item) => item.id), [p2.id, u2.id, p1.id, u1.id]);

  // --user decision cannot supersede a project decision (isolated scope).
  assert.notEqual(box.raw(["memory", "decide", "Cross", "--user", "--supersedes", "p1"]).status, 0);
});

test("--closes dismisses rotate:<seq> and closes open pending/next heads while rejecting checkpoints", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "close-test"]);

  // Record a checkpoint (must be rejected by --closes), an open pending, an open next, and a decision.
  box.json(["memory", "checkpoint", "--file", "-"], {
    input: JSON.stringify({
      id: "stage-1", scope: "m1", run: "r1", origin: "codex", title: "Stage 1", next: "Finish", stageClosed: true,
    }),
  });
  box.json(["memory", "rotate", "watch", "--client", "codex", "--mission", "m1", "--stage", "stage-1", "--session", "s1"]);
  box.sendHook("codex", { hook_event_name: "Stop", session_id: "s1" });
  const [req] = box.json(["memory", "rotate", "status"]).pending;
  assert.ok(req);

  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "todo-1", kind: "pending", state: "open", origin: "codex", title: "Open todo" }),
  });
  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "next-1", kind: "next", state: "open", origin: "codex", title: "Open next" }),
  });

  // Reject stage checkpoint with --closes.
  const cpClose = box.raw(["memory", "decide", "Bad close", "--closes", "stage-1"]);
  assert.notEqual(cpClose.status, 0);
  assert.match(cpClose.stderr, /stage checkpoint/);
  // Reject non-pending/next record with --closes.
  box.json(["memory", "decide", "Keep node 24", "--id", "node-24"]);
  assert.notEqual(box.raw(["memory", "decide", "Bad close", "--closes", "node-24"]).status, 0);

  // Same-id decision/test/reference records and even the new decision id must not collide with --closes <id>.
  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "shared-id", kind: "reference", state: "unverified", origin: "codex", title: "Ref" }),
  });
  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "shared-id", kind: "pending", state: "open", origin: "codex", title: "Open shared" }),
  });
  const sharedDec = box.json(["memory", "decide", "Resolve shared", "--id", "shared-id", "--closes", "shared-id"]);
  assert.equal(sharedDec.id, "shared-id");
  assert.equal(sharedDec.closed.length, 1);
  assert.equal(sharedDec.closed[0].type, "pending");
  assert.equal(sharedDec.closed[0].id, "shared-id");

  // Repeatable --closes: close rotate:<seq> and todo-1 in one decide call.
  const res = box.json([
    "memory", "decide", "Drop old rotation and close todo", "--id", "cleanup-dec",
    "--closes", "rotate:" + req.seq, "--closes", "todo-1",
  ]);
  assert.equal(res.closed.length, 2);
  assert.equal(box.json(["memory", "rotate", "status"]).pending.length, 0);

  // Verify rotate-dismissed has reason = "decision:<id>".
  const db = new DatabaseSync(join(box.home, "state.sqlite"), { readOnly: true });
  try {
    const dismissed = db.prepare("SELECT payload FROM autoclear WHERE kind='rotate-dismissed'").all()
      .map((row) => JSON.parse(row.payload));
    assert.equal(dismissed.length, 1);
    assert.equal(dismissed[0].reason, "decision:cleanup-dec");
    assert.equal(dismissed[0].client, "codex");
  } finally {
    db.close();
  }

  // Closed pending head is skipped by resume(), while open next-1 still appears.
  const resumeText = box.run(["memory", "resume"]);
  assert.doesNotMatch(resumeText, /todo-1/);
  assert.match(resumeText, /next-1/);

  // --closes rotate:<seq> across projects and with --user must be rejected without dismissing the request.
  const otherProj = join(box.base, "other-proj");
  mkdirSync(otherProj);
  box.json(["memory", "init", "other-proj"], { cwd: otherProj });
  box.json(["memory", "checkpoint", "--file", "-"], {
    cwd: otherProj,
    input: JSON.stringify({ id: "st-other", scope: "m2", run: "r1", origin: "codex", title: "Other", next: "Go", stageClosed: true }),
  });
  box.json(["memory", "rotate", "watch", "--client", "codex", "--mission", "m2", "--stage", "st-other", "--session", "s-other"], { cwd: otherProj });
  box.sendHook("codex", { hook_event_name: "Stop", session_id: "s-other" });
  const [otherReq] = box.json(["memory", "rotate", "status"], { cwd: otherProj }).pending;
  assert.ok(otherReq);

  const crossProj = box.raw(["memory", "decide", "Cross close", "--closes", "rotate:" + otherReq.seq]);
  assert.notEqual(crossProj.status, 0);
  const userClose = box.raw(["memory", "decide", "User close", "--user", "--closes", "rotate:" + otherReq.seq]);
  assert.notEqual(userClose.status, 0);
  assert.equal(box.json(["memory", "rotate", "status"], { cwd: otherProj }).pending.length, 1);
});

test("SessionStart & PreCompact: active decisions order, cap 5+7, 1500B budget, deduped resume, clean /clear", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "hook-proj"]);

  // Clean /clear with zero decisions outputs "".
  const emptyClear = box.sendHook("claude", { hook_event_name: "SessionStart", session_id: "c0", source: "clear", cwd: box.cwd });
  assert.equal(emptyClear, "");

  // Create 6 user decisions and 8 project decisions.
  for (let i = 1; i <= 6; i++) {
    box.json(["memory", "decide", "User pref " + i, "--user", "--id", "u-" + i], { cwd: box.elsewhere });
  }
  for (let i = 1; i <= 8; i++) {
    box.json(["memory", "decide", "Proj rule " + i, "--id", "p-" + i]);
  }
  // Create a pending item and a pending rotation request.
  box.json(["memory", "record", "--file", "-"], {
    input: JSON.stringify({ id: "open-item", kind: "pending", state: "open", origin: "codex", title: "Verify hook order" }),
  });
  box.json(["memory", "checkpoint", "--file", "-"], {
    input: JSON.stringify({ id: "st", scope: "m", run: "r1", origin: "codex", title: "Stage", next: "Go", stageClosed: true }),
  });
  box.json(["memory", "rotate", "watch", "--client", "codex", "--mission", "m", "--stage", "st", "--session", "s-old"]);
  box.sendHook("codex", { hook_event_name: "Stop", session_id: "s-old" });

  // Active decisions block respects 5 user + 7 project caps, <=1500 bytes, and +N more.
  const notice = activeDecisionsNotice(box.cwd);
  assert.ok(Buffer.byteLength(notice.text, "utf8") <= 1500);
  assert.match(notice.text, /\(\+2 more: pathos memory decisions --all\)/);
  assert.match(notice.text, /- \[u-6\] \(user\) User pref 6/);
  assert.doesNotMatch(notice.text, /- \[u-1\] \(user\)/);
  assert.match(notice.text, /- \[p-8\] \(hook-proj\) Proj rule 8/);
  assert.doesNotMatch(notice.text, /- \[p-1\] \(hook-proj\)/);

  // SessionStart order: Active Decisions -> resume() (deduplicated against p-2..p-8) -> rotation notice.
  for (const client of ["claude", "codex", "antigravity"]) {
    const rawOut = box.sendHook(client, {
      hook_event_name: "SessionStart",
      session_id: "fresh-" + client,
      conversationId: "fresh-" + client,
      source: "startup",
      cwd: box.cwd,
    });
    const parsed = JSON.parse(rawOut);
    const ctx = client === "antigravity"
      ? parsed.injectSteps[0].systemMessage.systemMessage
      : parsed.hookSpecificOutput.additionalContext;
    const decIdx = ctx.indexOf("# PATHOS · Active Decisions");
    const resIdx = ctx.indexOf("# PATHOS · hook-proj");
    assert.ok(decIdx === 0);
    assert.ok(resIdx > decIdx);
    // p-8 was already shown in Active Decisions so resume() deduplicated it, while p-1 (beyond cap 7) remains in resume().
    assert.doesNotMatch(ctx.slice(resIdx), /- p-8 \[/);
    assert.match(ctx.slice(resIdx), /- p-1 \[/);
    assert.match(ctx.slice(resIdx), /- open-item \[/);
    if (client === "codex") {
      const rotIdx = ctx.indexOf("pedidos de rotação") >= 0
        ? ctx.indexOf("pedidos de rotação")
        : ctx.indexOf("pedido de rotação");
      assert.ok(rotIdx > resIdx);
    }
  }

  // PreCompact works for BOTH claude and codex, even from an unenrolled cwd (_user decisions).
  for (const client of ["claude", "codex"]) {
    const preEnrolled = box.sendHook(client, { hook_event_name: "PreCompact", session_id: "pc-1", cwd: box.cwd });
    assert.match(preEnrolled, /Preserve approved decisions/);
    assert.match(preEnrolled, /# PATHOS · Active Decisions/);

    const preUnenrolled = box.sendHook(client, { hook_event_name: "PreCompact", session_id: "pc-2", cwd: box.elsewhere });
    assert.match(preUnenrolled, /Preserve approved decisions/);
    assert.match(preUnenrolled, /- \[u-6\] \(user\) User pref 6/);
    assert.doesNotMatch(preUnenrolled, /Proj rule/);
  }
});

test("hook Active Decisions truncates lines above 120 chars and total output above 1500 bytes", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "trunc-proj"]);

  const longMultiByte = "ç".repeat(150);
  for (let i = 1; i <= 5; i++) {
    box.json(["memory", "decide", i + " " + longMultiByte, "--user", "--id", "tu-" + i], { cwd: box.elsewhere });
  }
  for (let i = 1; i <= 7; i++) {
    box.json(["memory", "decide", i + " " + longMultiByte, "--id", "tp-" + i]);
  }

  const notice = activeDecisionsNotice(box.cwd);
  assert.ok(Buffer.byteLength(notice.text, "utf8") <= 1500);
  const lines = notice.text.split("\n");
  const decisionLines = lines.filter((line) => line.startsWith("- ["));
  assert.ok(decisionLines.length > 0 && decisionLines.length < 12);
  for (const line of decisionLines) {
    assert.equal(line.length, 120);
    assert.ok(line.endsWith("..."));
  }
  const omitted = 12 - decisionLines.length;
  assert.equal(lines.at(-1), "(+" + omitted + " more: pathos memory decisions --all)");

  // SessionStart delivers the truncated Active Decisions block cleanly.
  const hookOut = JSON.parse(box.sendHook("claude", {
    hook_event_name: "SessionStart", session_id: "s-trunc", source: "startup", cwd: box.cwd,
  })).hookSpecificOutput.additionalContext;
  assert.ok(hookOut.startsWith(notice.text));
});

test("Bug A: crossing threshold then ceiling auto-dismisses prior request; self-requests hidden and compacted dismissed", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "bug-a"]);
  box.json(["memory", "checkpoint", "--file", "-"], {
    input: JSON.stringify({ id: "impl", scope: "m", run: "r1", origin: "codex", title: "Stage impl", next: "Ship" }),
  });
  box.json(["memory", "rotate", "watch", "--client", "codex", "--mission", "m", "--stage", "impl", "--session", "sess-1"]);

  // Threshold triggers request #1; ceiling triggers request #2 and auto-dismisses #1.
  const r1 = runMemory({ _: ["memory", "rotate", "evaluate"], client: "codex", session: "sess-1", busy: false,
    context: { inputTokens: 130000 } }, box.cwd);
  assert.equal(r1.action, "rotate");
  assert.equal(r1.reason, "context-threshold");
  const r2 = runMemory({ _: ["memory", "rotate", "evaluate"], client: "codex", session: "sess-1", busy: false,
    context: { inputTokens: 180000 } }, box.cwd);
  assert.equal(r2.action, "rotate");
  assert.equal(r2.reason, "context-ceiling");

  const pending = box.json(["memory", "rotate", "status"]).pending;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reason, "context-ceiling");

  // Same session never sees its own pending request in rotationPendingNotice, while another session does.
  assert.equal(rotationPendingNotice("codex", { session_id: "sess-1", source: "startup" }), "");
  assert.match(rotationPendingNotice("codex", { session_id: "sess-other", source: "startup" }), /context-ceiling/);

  // Compact on sess-1 auto-dismisses self's context-* pending request.
  assert.equal(rotationPendingNotice("codex", { session_id: "sess-1", source: "compact" }), "");
  assert.equal(box.json(["memory", "rotate", "status"]).pending.length, 0);

  // Post-compact re-threshold mints a new request (not deduped against dismissed request).
  const r3 = runMemory({ _: ["memory", "rotate", "evaluate"], client: "codex", session: "sess-1", busy: false,
    context: { inputTokens: 130000 } }, box.cwd);
  assert.equal(r3.action, "rotate");
  assert.equal(r3.reason, "context-threshold");
  assert.equal(r3.first, true);
  const afterCompact = box.json(["memory", "rotate", "status"]).pending;
  assert.equal(afterCompact.length, 1);
  assert.equal(afterCompact[0].reason, "context-threshold");
  assert.ok(afterCompact[0].seq > pending[0].seq);

  // Re-threshold after explicit dismiss also mints a new request.
  box.json(["memory", "rotate", "dismiss", "--client", "codex", "--pick", String(afterCompact[0].seq)]);
  const r4 = runMemory({ _: ["memory", "rotate", "evaluate"], client: "codex", session: "sess-1", busy: false,
    context: { inputTokens: 130000 } }, box.cwd);
  assert.equal(r4.action, "rotate");
  assert.equal(r4.first, true);
  const afterDismiss = box.json(["memory", "rotate", "status"]).pending;
  assert.equal(afterDismiss.length, 1);
  assert.ok(afterDismiss[0].seq > afterCompact[0].seq);
});

test("rotate status, memory status, --project override, --max-age, and worktree resolution", (t) => {
  const box = sandbox(t);

  // Unenrolled empty store: rotate status & memory status work without failing.
  const emptyRot = box.json(["memory", "rotate", "status"], { cwd: box.elsewhere });
  assert.equal(emptyRot.project, null);
  assert.deepEqual(emptyRot.pending, []);
  const emptyStatus = box.json(["memory", "status"], { cwd: box.elsewhere });
  assert.equal(emptyStatus.enrolled, false);
  assert.deepEqual(emptyStatus.projects, []);

  // Initialize git repo BEFORE init vs AFTER init: test worktree resolution in both cases.
  const repoA = join(box.base, "repo-a");
  mkdirSync(repoA);
  box.json(["memory", "init", "alpha"], { cwd: repoA });
  execFileSync("git", ["init"], { cwd: repoA, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "init"], {
    cwd: repoA, stdio: "ignore",
  });
  const wtA = join(box.base, "wt-a");
  execFileSync("git", ["worktree", "add", "-b", "wt", wtA], { cwd: repoA, stdio: "ignore" });
  assert.equal(box.json(["memory", "status"], { cwd: wtA }).project, "alpha");

  // Standard git repo initialized before memory init + linked worktree.
  const repoB = join(box.base, "repo-b");
  mkdirSync(repoB);
  execFileSync("git", ["init"], { cwd: repoB, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "init"], {
    cwd: repoB, stdio: "ignore",
  });
  box.json(["memory", "init", "beta"], { cwd: repoB });
  const wtB = join(box.base, "wt-b");
  execFileSync("git", ["worktree", "add", "-b", "wt", wtB], { cwd: repoB, stdio: "ignore" });
  assert.equal(box.json(["memory", "status"], { cwd: wtB }).project, "beta");

  // --project overrides cwd across status, decide, decisions, resume, rotate policy, and rotate status.
  box.json(["memory", "decide", "Alpha from elsewhere", "--project", "alpha", "--id", "a1"], { cwd: box.elsewhere });
  assert.match(box.run(["memory", "decisions", "--project", "alpha"], { cwd: box.elsewhere }), /\[a1\] Alpha from elsewhere/);
  assert.equal(box.json(["memory", "status", "--project", "alpha"], { cwd: box.elsewhere }).project, "alpha");
  assert.match(box.run(["memory", "resume", "--project", "alpha"], { cwd: box.elsewhere }), /# PATHOS · alpha/);

  const pol = box.json(["memory", "rotate", "policy", "--max-age", "15", "--project", "alpha"], { cwd: box.elsewhere });
  assert.equal(pol.project, "alpha");
  assert.equal(pol.policy.handoffMaxAgeMinutes, 15);
  assert.equal(box.json(["memory", "rotate", "status", "--project", "alpha"], { cwd: box.elsewhere }).policy.handoffMaxAgeMinutes, 15);

  // rotate status from unenrolled cwd lists all projects and all pending requests.
  box.json(["memory", "checkpoint", "--file", "-"], {
    cwd: repoB,
    input: JSON.stringify({ id: "b1", scope: "mb", run: "r1", origin: "codex", title: "B1", next: "Go", stageClosed: true }),
  });
  box.json(["memory", "rotate", "watch", "--client", "codex", "--mission", "mb", "--stage", "b1", "--session", "sb"], { cwd: repoB });
  box.sendHook("codex", { hook_event_name: "Stop", session_id: "sb" });

  const globalRot = box.json(["memory", "rotate", "status"], { cwd: box.elsewhere });
  assert.equal(globalRot.project, null);
  assert.deepEqual(globalRot.projects.map((p) => p.project), ["alpha", "beta"]);
  assert.equal(globalRot.pending.length, 1);
  assert.equal(globalRot.pending[0].project, "beta");

  const globalStatus = box.json(["memory", "status"], { cwd: box.elsewhere });
  assert.equal(globalStatus.enrolled, false);
  assert.deepEqual(globalStatus.projects, ["alpha", "beta"]);

  // --project on commands that name no project must fail with a clear error instead of being silently ignored.
  for (const cmd of [
    ["memory", "init", "gamma", "--project", "alpha"],
    ["memory", "rotate", "watch", "--client", "codex", "--mission", "m", "--stage", "s", "--project", "alpha"],
    ["usage", "quota", "antigravity", "--file", "-", "--project", "alpha"],
  ]) {
    const res = box.raw(cmd, { cwd: repoA, input: "{}" });
    assert.notEqual(res.status, 0, "expected --project failure for: " + cmd.join(" "));
    assert.match(res.stderr, /--project/);
  }

  // Write a tiny bundle export check to ensure older schema compatibility (no new kinds/states).
  const exported = box.json(["memory", "export"], { cwd: repoA });
  assert.equal(exported.events[0].kind, "decision");
  assert.equal(exported.events[0].state, "approved");

  // --project in resume and resumeStage uses target project's workspace root (branch + relative proof), not caller's cwd.
  execFileSync("git", ["checkout", "-b", "branch-a"], { cwd: repoA, stdio: "ignore" });
  execFileSync("git", ["checkout", "-b", "branch-b"], { cwd: repoB, stdio: "ignore" });
  box.json(["memory", "decide", "Beta branch rule", "--id", "b-rule", "--scope", "branch-b"], { cwd: repoB });
  box.json(["memory", "decide", "Alpha-named rule in beta", "--id", "a-rule", "--scope", "branch-a"], { cwd: repoB });

  writeFileSync(join(repoB, "beta-proof.txt"), "ok\n");
  writeFileSync(join(repoA, "alpha-only-proof.txt"), "ok\n");
  const relBetaRev = "11111111-1111-4111-8111-111111111111";
  const relAlphaRev = "22222222-2222-4222-8222-222222222222";
  const cpBetaRev = "33333333-3333-4333-8333-333333333333";
  const cpAlphaRev = "44444444-4444-4444-8444-444444444444";
  const db = new DatabaseSync(join(box.home, "state.sqlite"));
  try {
    const ins = db.prepare("INSERT INTO events VALUES (?, ?, ?)");
    const at = new Date().toISOString();
    ins.run("beta", relBetaRev, JSON.stringify({
      id: "t-beta", kind: "test", state: "pass", scope: "m-proof", origin: "codex",
      title: "Beta proof", detail: "ok", build: "b1", environment: "local",
      evidence: { label: "beta-proof.txt", path: "beta-proof.txt" }, parents: [], revision: relBetaRev, at,
    }));
    ins.run("beta", relAlphaRev, JSON.stringify({
      id: "t-alpha-only", kind: "test", state: "pass", scope: "m-proof", origin: "codex",
      title: "Alpha-only proof", detail: "ok", build: "b1", environment: "local",
      evidence: { label: "alpha-only-proof.txt", path: "alpha-only-proof.txt" }, parents: [], revision: relAlphaRev, at,
    }));
    ins.run("beta", cpBetaRev, JSON.stringify({
      id: "st-beta", kind: "next", state: "open", scope: "m-proof", origin: "codex",
      title: "Stage beta", detail: "", build: "b1", environment: "local",
      evidence: { label: "", path: "" }, parents: [],
      checkpoint: { version: 1, run: "r1", next: "Proceed", proof: relBetaRev, ifUnavailable: "Rerun" },
      revision: cpBetaRev, at,
    }));
    ins.run("beta", cpAlphaRev, JSON.stringify({
      id: "st-alpha-only", kind: "next", state: "open", scope: "m-proof", origin: "codex",
      title: "Stage alpha-only", detail: "", build: "b1", environment: "local",
      evidence: { label: "", path: "" }, parents: [],
      checkpoint: { version: 1, run: "r1", next: "Proceed", proof: relAlphaRev, ifUnavailable: "Rerun" },
      revision: cpAlphaRev, at,
    }));
  } finally {
    db.close();
  }

  const resFromA = box.run(["memory", "resume", "--project", "beta"], { cwd: repoA });
  assert.ok(resFromA.indexOf("- b-rule [branch-b]") < resFromA.indexOf("- a-rule [branch-a]"),
    "expected beta's branch-b rule to outrank branch-a rule when running from repoA");
  assert.match(resFromA, /t-beta \[m-proof\/local\].*beta-proof\.txt \(available\)/);
  assert.match(resFromA, /t-alpha-only \[m-proof\/local\].*alpha-only-proof\.txt \(unavailable\)/);

  const stageBeta = box.json(["memory", "resume", "--project", "beta", "--mission", "m-proof", "--stage", "st-beta"], { cwd: repoA });
  assert.equal(stageBeta.status, "ready");
  assert.equal(stageBeta.proof.status, "present");

  const stageAlphaOnly = box.json(["memory", "resume", "--project", "beta", "--mission", "m-proof", "--stage", "st-alpha-only"], { cwd: repoA });
  assert.equal(stageAlphaOnly.status, "check-proof");
  assert.equal(stageAlphaOnly.proof.status, "unavailable");
});

test("memory subcommands reject unknown flags instead of silently ignoring them (decide --text regression)", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "strict-flags"]);

  // Real regression case: `pathos memory decide meu-slug --text 'texto'` must fail and store nothing.
  const badDecide = box.raw(["memory", "decide", "meu-slug", "--text", "texto"]);
  assert.notEqual(badDecide.status, 0);
  assert.match(badDecide.stderr, /--text/);
  assert.match(badDecide.stderr, /pathos memory decide '<texto>' --id <slug>/);
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);

  // Unknown kebab-case flag and other memory subcommands using the same parser must fail with usage.
  for (const [cmd, flag] of [
    [["memory", "decide", "--unknown-flag", "algo"], "--unknown-flag"],
    [["memory", "decisions", "--bogus"], "--bogus"],
    [["memory", "promise", "Fazer algo", "--text", "nao"], "--text"],
    [["memory", "promises", "--bogus"], "--bogus"],
    [["memory", "ficha", "add", "--title", "t", "--text", "bad"], "--text"],
    [["memory", "ficha", "list", "--bogus"], "--bogus"],
    [["memory", "sintonia", "show", "--bogus"], "--bogus"],
    [["memory", "status", "--bogus"], "--bogus"],
    [["memory", "resume", "--bogus"], "--bogus"],
    [["memory", "propose", "--file", "x", "--bogus"], "--bogus"],
    [["memory", "assist", "--file", "x", "--bogus"], "--bogus"],
    [["memory", "headlight", "cost", "--bogus"], "--bogus"],
  ]) {
    const res = box.raw(cmd);
    assert.notEqual(res.status, 0, "expected unknown flag error for: " + cmd.join(" "));
    assert.ok(res.stderr.includes(flag), "stderr should name " + flag + ": " + res.stderr);
    assert.match(res.stderr, /Usage:/);
  }
});

test("memory flags: --json is accepted on every memory command", async () => {
  const { assertKnownFlags } = await import("../bin/memory.mjs");
  assert.doesNotThrow(() => assertKnownFlags({ _: ["memory", "status"], json: true }, ["project"], "pathos memory status"));
});

test("memory decide rejects extra positional args (inverted slug + text) and teaches the right syntax", (t) => {
  const box = sandbox(t);

  // Even before init, extra positional args fail closed and create no state.sqlite.
  const preInit = box.raw(["memory", "decide", "minha-regra", "texto da regra"], { cwd: box.elsewhere });
  assert.notEqual(preInit.status, 0);
  assert.equal(preInit.stderr.trim(), 'PATHOS error: use pathos memory decide "texto da regra" --id minha-regra');
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  box.json(["memory", "init", "pos-check"]);

  // Slug first, text second -> teaches decide "<text>" --id <slug> using user's values.
  const inverted = box.raw(["memory", "decide", "minha-regra", "texto da regra"]);
  assert.notEqual(inverted.status, 0);
  assert.equal(inverted.stderr.trim(), 'PATHOS error: use pathos memory decide "texto da regra" --id minha-regra');
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);

  // Text first, slug second -> still detects which is the slug and teaches the right form.
  const textFirst = box.raw(["memory", "decide", "texto da regra", "minha-regra"]);
  assert.notEqual(textFirst.status, 0);
  assert.equal(textFirst.stderr.trim(), 'PATHOS error: use pathos memory decide "texto da regra" --id minha-regra');
  assert.equal(box.json(["memory", "decisions", "--json"]).decisions.length, 0);

  // Secret in extra positional args is never echoed back.
  const secretExtra = box.raw(["memory", "decide", "minha-regra", "token=super-secret-value-12345"]);
  assert.notEqual(secretExtra.status, 0);
  assert.doesNotMatch(secretExtra.stderr, /super-secret-value-12345/);

  // Single positional continues working as before.
  const ok = box.json(["memory", "decide", "texto da regra"]);
  assert.equal(ok.kind, "decision");
  assert.equal(ok.title, "texto da regra");
});
