import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runSessionCli } from "../bin/session-close.mjs";
import { setRole } from "../bin/found.mjs";
import { clearPredecessor, leanResume, rotationDecision, rotationEvent, rotationHook, rotationHookOutput, runMemory }
  from "../bin/memory.mjs";

const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const MISSION = "pathos/autoclear";

function sandbox(t, slug = "rot-test") {
  const base = mkdtempSync(join(tmpdir(), "pathos-autoclear-"));
  const cwd = join(base, "project");
  // Stands in for C:\ — an unregistered folder where the client was opened.
  const elsewhere = join(base, "elsewhere");
  mkdirSync(cwd);
  mkdirSync(elsewhere);
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = join(base, "memory");
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    rmSync(base, { recursive: true, force: true });
  });
  const claudeHome = join(base, "claude-home");
  const sessionDir = join(claudeHome, "projects", "C--");
  mkdirSync(sessionDir, { recursive: true });
  const env = {
    CLAUDE_CONFIG_DIR: claudeHome,
    CODEX_HOME: join(base, "codex-home"),
    LOCALAPPDATA: join(base, "appdata"),
  };
  const memIn = (dir) => (command, rest = {}) => runMemory({ _: ["memory", ...command], ...rest }, dir);
  const mem = memIn(cwd);
  const stdin = (value) => {
    const file = join(base, "in-" + Math.random().toString(36).slice(2) + ".json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const checkpoint = (stage, rest = {}) => mem(["checkpoint"], { file: stdin({
    id: stage, scope: MISSION, run: "r1", origin: "claude", title: "Handoff " + stage,
    detail: "Estado completo da etapa", next: "Rodar a suíte completa de " + stage, ...rest,
  }) });
  // Claude transcript: optional derived-from link, usage sample and free text (token, revisions).
  const transcript = (session, { predecessor, inputTokens, text = [] } = {}) => {
    const file = join(sessionDir, session + ".jsonl");
    const lines = [{ type: "permission-mode", sessionId: session }];
    if (predecessor) lines.push({ type: "derived-from", v: 1, sessionId: session,
      sessions: [{ type: "claude_code_session", id: predecessor, via: "clear" }] });
    if (inputTokens) lines.push({ type: "assistant", sessionId: session, message: { id: "m-" + session, model: "claude-test",
      usage: { input_tokens: 10, cache_read_input_tokens: inputTokens - 10, output_tokens: 5 } } });
    for (const line of text) lines.push({ type: "user", sessionId: session, message: { role: "user", content: line } });
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
    return file;
  };
  const send = (client, payload, extra = {}) => execFileSync(node, ["--disable-warning=ExperimentalWarning", hook, client], {
    env: { ...process.env, ...env, ...extra }, encoding: "utf8", input: JSON.stringify({ cwd: elsewhere, ...payload }),
  });
  const json = (output) => (output ? JSON.parse(output) : null);
  // Claude events from C:\ (elsewhere) by default.
  const stop = (session, rest = {}) => json(send("claude", { hook_event_name: "Stop", session_id: session,
    transcript_path: join(sessionDir, session + ".jsonl"), background_tasks: [], ...rest }));
  const start = (session, rest = {}) => json(send("claude", { hook_event_name: "SessionStart", session_id: session,
    source: "clear", transcript_path: join(sessionDir, session + ".jsonl"), ...rest }));
  const prompt = (session, rest = {}) => json(send("claude", { hook_event_name: "UserPromptSubmit", session_id: session,
    transcript_path: join(sessionDir, session + ".jsonl"), prompt: "continua", ...rest }));
  const pending = () => mem(["rotate", "status"]).pending;
  mem(["init", slug]);
  return { base, cwd, elsewhere, env, sessionDir, mem, memIn, stdin, checkpoint, transcript, send, stop, start, prompt, pending };
}

const stage = (rest = {}) => ({ mission: MISSION, stage: "impl", status: "ready", revision: "r-1", origin: "claude",
  at: new Date().toISOString(), ...rest });

test("auto-bind opt-in, idempotence, handoff and clear successor", (t) => {
  const box = sandbox(t);
  const previousClaudeHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = box.env.CLAUDE_CONFIG_DIR;
  t.after(() => { if (previousClaudeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previousClaudeHome; });
  execFileSync("git", ["init", "-q"], { cwd: box.cwd });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "initial"], { cwd: box.cwd });
  // Re-enroll the Git locator after initializing the fixture repository.
  box.mem(["init", "rot-test"], { attach: true });
  const transcript = box.transcript("auto", { inputTokens: 125000 });
  const payload = { hook_event_name: "Stop", cwd: box.cwd, session_id: "auto", transcript_path: transcript, background_tasks: [] };
  assert.equal(rotationHook("claude", "Stop", payload).reason, "unbound");
  assert.equal(box.mem(["rotate", "policy"]).policy.autoBind, false);
  box.mem(["rotate", "policy"], { autoBind: "on" });
  assert.equal(rotationHook("claude", "SubagentStop", { ...payload, agent_id: "child" }).reason, "unbound");
  const first = rotationHook("claude", "Stop", payload);
  assert.equal(first.action, "handoff", JSON.stringify(first));
  assert.match(rotationHookOutput("claude", "Stop", first, payload).hookSpecificOutput.additionalContext, /pathos session close --client claude --session auto/);
  rotationHook("claude", "Stop", payload);
  assert.equal(box.mem(["rotate", "status"]).bindings.length, 1);
  assert.equal(runSessionCli({ _: ["session", "close"], client: "claude", session: "auto", next: "Continue" }, box.cwd, () => {}), 0);
  const resumed = box.mem(["resume"], { mission: "rot-test/session", stage: "session-close" });
  assert.equal(resumed.status, "ready");
  assert.equal(resumed.origin, "claude");
  box.transcript("auto", { inputTokens: 125000, text: [resumed.revision] });
  assert.equal(rotationHook("claude", "Stop", payload).action, "rotate");
  const successor = box.transcript("new", { predecessor: "auto" });
  const result = rotationHook("claude", "SessionStart", { source: "clear", session_id: "new", transcript_path: successor });
  assert.equal(result.gate, "pass");
  assert.match(result.text, /rot-test\/session/);
  box.mem(["rotate", "policy"], { autoBind: "off" });
  assert.equal(rotationHook("claude", "Stop", { ...payload, session_id: "other" }).reason, "unbound");
});

test("Stop with automatic binding fits the hook budget", (t) => {
  const box = sandbox(t);
  box.mem(["rotate", "policy"], { autoBind: "on" });
  box.transcript("timed", { inputTokens: 1000 });
  const start = performance.now();
  box.stop("timed", { cwd: box.cwd });
  const elapsed = performance.now() - start;
  t.diagnostic(`Stop com auto-bind: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 8000);
  assert.equal(box.mem(["rotate", "status"]).bindings.length, 1);
});

function useClaudeHome(t, box) {
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = box.env.CLAUDE_CONFIG_DIR;
  t.after(() => { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; });
}

const sameDir = (a, b) => realpathSync.native(a).toLowerCase() === realpathSync.native(b).toLowerCase();

function activeBindings() {
  const db = new DatabaseSync(join(process.env.PATHOS_MEMORY_HOME, "state.sqlite"), { readOnly: true });
  try {
    return db.prepare("SELECT payload FROM autoclear WHERE kind='binding' ORDER BY seq").all()
      .map((row) => JSON.parse(row.payload)).filter((row) => row.active !== false);
  } finally {
    db.close();
  }
}

test("delegator role binds a session opened outside the project and its /clear successor resumes", (t) => {
  const box = sandbox(t);
  useClaudeHome(t, box);
  execFileSync("git", ["init", "-q"], { cwd: box.cwd });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "initial"], { cwd: box.cwd });
  box.mem(["init", "rot-test"], { attach: true });
  box.mem(["rotate", "policy"], { autoBind: "on" });
  const transcript = box.transcript("dono", { inputTokens: 125000 });
  const payload = { hook_event_name: "Stop", cwd: box.elsewhere, session_id: "dono", transcript_path: transcript, background_tasks: [] };
  assert.equal(rotationHook("claude", "Stop", payload).reason, "unbound");
  setRole({ project: "rot-test", session: "dono", client: "claude" });
  // A subagent of the delegator is never bound through the role.
  assert.equal(rotationHook("claude", "SubagentStop", { ...payload, agent_id: "child" }).reason, "unbound");
  assert.equal(rotationHook("claude", "Stop", payload).action, "handoff");
  rotationHook("claude", "Stop", payload);
  const bindings = box.mem(["rotate", "status"]).bindings;
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0].mission, "rot-test/session");
  assert.equal(bindings[0].via, "delegador");
  assert.ok(sameDir(activeBindings()[0].worktree, box.cwd), activeBindings()[0].worktree);
  // Another session of the same client holds no role and stays unbound.
  assert.equal(rotationHook("claude", "Stop", { ...payload, session_id: "outra" }).reason, "unbound");
  assert.equal(runSessionCli({ _: ["session", "close"], client: "claude", session: "dono", next: "Continue" }, box.elsewhere, () => {}), 0);
  const resumed = box.mem(["resume"], { mission: "rot-test/session", stage: "session-close" });
  assert.equal(resumed.status, "ready");
  box.transcript("dono", { inputTokens: 125000, text: [resumed.revision] });
  assert.equal(rotationHook("claude", "Stop", payload).action, "rotate");
  box.transcript("sucessor", { predecessor: "dono" });
  const output = box.start("sucessor");
  const context = output.hookSpecificOutput.additionalContext;
  assert.match(context, /rot-test\/session/);
  assert.match(context, /Próximo passo: Continue/);
  const moved = box.mem(["rotate", "status"]).bindings;
  assert.equal(moved.length, 1);
  assert.ok(sameDir(activeBindings()[0].worktree, box.cwd));
});

test("delegator role: expired, two projects or auto-bind off never bind", (t) => {
  const box = sandbox(t);
  const payload = (session) => ({ hook_event_name: "Stop", cwd: box.elsewhere, session_id: session,
    transcript_path: box.transcript(session, { inputTokens: 1000 }), background_tasks: [] });
  // Role set but the project did not opt in.
  setRole({ project: "rot-test", session: "s-off", client: "claude" });
  assert.equal(rotationHook("claude", "Stop", payload("s-off")).reason, "role-auto-bind-off");
  box.mem(["rotate", "policy"], { autoBind: "on" });
  setRole({ project: "rot-test", session: "s-old", client: "claude", now: Date.now() - 25 * 3600e3 });
  assert.equal(rotationHook("claude", "Stop", payload("s-old")).reason, "unbound");
  // A role of another client does not bind a Claude session.
  setRole({ project: "rot-test", session: "s-codex", client: "codex" });
  assert.equal(rotationHook("claude", "Stop", payload("s-codex")).reason, "unbound");
  const other = join(box.base, "other");
  mkdirSync(other);
  box.memIn(other)(["init", "rot-two"]);
  box.memIn(other)(["rotate", "policy"], { autoBind: "on" });
  setRole({ project: "rot-test", session: "s-two", client: "claude" });
  setRole({ project: "rot-two", session: "s-two", client: "claude" });
  assert.equal(rotationHook("claude", "Stop", payload("s-two")).reason, "ambiguous-role");
  assert.equal(rotationHook("claude", "Stop", payload("s-two")).reason, "ambiguous-role");
  assert.equal(box.mem(["rotate", "status"]).bindings.length, 0);
});

test("policy: stage closed or context over threshold; handoff complete and recent; nothing in progress", () => {
  const base = { policy: {}, stage: stage(), client: "claude", closed: false, busy: false, newerInScope: false };
  assert.equal(rotationDecision({ ...base, context: { inputTokens: 100000 } }).action, "none");
  assert.equal(rotationDecision({ ...base, context: {} }).reason, "context-unavailable");
  const threshold = rotationDecision({ ...base, context: { inputTokens: 125000 } });
  assert.deepEqual([threshold.action, threshold.reason, threshold.context.ceilingTokens], ["rotate", "context-threshold", 200000]);
  assert.equal(rotationDecision({ ...base, context: { inputTokens: 180000 } }).reason, "context-ceiling");
  assert.equal(rotationDecision({ ...base, closed: true, context: {} }).reason, "stage-closed");
  assert.equal(rotationDecision({ ...base, context: { inputTokens: 300000, windowTokens: 475000 } }).reason, "context-threshold");
  assert.equal(rotationDecision({ ...base, policy: { ceilingTokens: 150000 }, context: { inputTokens: 95000 } }).reason,
    "context-threshold");
  assert.equal(rotationDecision({ ...base, policy: { thresholdRatio: 0.8 }, context: { inputTokens: 125000 } }).action, "none");
  const closed = { ...base, closed: true, context: {} };
  assert.deepEqual(rotationDecision({ ...closed, stage: stage({ origin: "codex" }) }).problems, ["handoff-other-agent"]);
  assert.deepEqual(rotationDecision({ ...closed, stage: stage({ at: "2026-01-01T00:00:00.000Z" }) }).problems, ["handoff-stale"]);
  assert.deepEqual(rotationDecision({ ...closed, newerInScope: true }).problems, ["records-after-handoff"]);
  assert.deepEqual(rotationDecision({ ...closed, stage: stage({ status: "check-proof" }) }).problems, ["stage-check-proof"]);
  assert.deepEqual(rotationDecision({ ...closed, stage: { mission: MISSION, stage: "impl", status: "missing" } }).problems,
    ["stage-missing"]);
  assert.deepEqual(rotationDecision({ ...closed, checks: ["handoff-not-seen"] }).problems, ["handoff-not-seen"]);
  assert.equal(rotationDecision({ ...closed, busy: true }).action, "defer");
  assert.equal(rotationDecision({ ...closed, busy: undefined }).activity, "unknown");
});

test("rotate-requested and rotated share one fixed format and are never external actions", () => {
  const fields = { project: "p", client: "codex", session: "abc", mission: MISSION, stage: "impl", revision: "r",
    reason: "context-threshold", context: { inputTokens: 1, ceilingTokens: 2, ratio: 0.5 } };
  const keys = ["type", "version", "project", "client", "session", "previousSession", "role", "worktree", "mission", "stage",
    "revision", "reason", "context", "gate", "at", "advisory", "externalAction"];
  for (const type of ["rotate-requested", "rotated"]) {
    const event = rotationEvent(type, fields);
    assert.deepEqual(Object.keys(event), keys);
    assert.deepEqual(Object.keys(event.context), ["inputTokens", "ceilingTokens", "ratio"]);
    assert.deepEqual([event.version, event.role, event.worktree], [2, "main", null]);
    assert.equal(event.externalAction, false);
    assert.equal(event.advisory, true);
  }
  assert.throws(() => rotationEvent("deploy", fields));
  assert.throws(() => rotationEvent("rotated", { ...fields, reason: "push" }));
});

test("derived-from: only the first line of this session counts and its first clear entry is the predecessor", (t) => {
  const box = sandbox(t);
  const file = join(box.base, "t.jsonl");
  const line = (value) => JSON.stringify(value);
  const derived = (sessions, sessionId = "new") => line({ type: "derived-from", v: 1, sessionId, sessions });
  writeFileSync(file, [line({ type: "permission-mode" }), derived([{ id: "old", via: "clear" }]),
    derived([{ id: "old", via: "clear" }, { id: "new", via: "compact" }])].join("\n"));
  assert.equal(clearPredecessor(file, "new"), "old");
  writeFileSync(file, derived([{ id: "x", via: "compact" }]));
  assert.equal(clearPredecessor(file, "new"), null);
  // A second /clear in a row: Claude lists the direct predecessor, then its ancestors and compactions.
  writeFileSync(file, derived([{ id: "mid", via: "clear" }, { id: "root", via: "clear" }, { id: "mid", via: "compact" }]));
  assert.equal(clearPredecessor(file, "new"), "mid");
  writeFileSync(file, derived([{ id: "new", via: "clear" }]));
  assert.equal(clearPredecessor(file, "new"), null);
  writeFileSync(file, derived([{ id: "old", via: "clear" }], "other"));
  assert.equal(clearPredecessor(file, "new"), null);
  assert.equal(clearPredecessor(join(box.base, "missing.jsonl"), "new"), null);
});

test("CLI flow: request once, resume only by predecessor or pick, idempotent per successor, binding moves on", (t) => {
  const box = sandbox(t);
  assert.deepEqual(box.mem(["rotate", "policy"], { threshold: "0.6", ceiling: "150000" }).policy.ceilingTokens, 150000);
  assert.equal(box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl", session: "s1" }).claimed, true);
  const cli = box.memIn(box.elsewhere);
  assert.equal(cli(["rotate", "evaluate"], { client: "claude", session: "s1", context: { inputTokens: 10 } }).action, "none");
  const head = box.checkpoint("impl", { stageClosed: true, detail: "ç".repeat(590) });
  const decision = cli(["rotate", "evaluate"], { client: "claude", session: "s1", busy: false });
  assert.deepEqual([decision.action, decision.reason, decision.first], ["rotate", "stage-closed", true]);
  assert.equal(decision.event.revision, head.revision);
  assert.equal(decision.event.worktree, box.cwd);
  assert.notEqual(decision.event.session, "s1");
  assert.equal(cli(["rotate", "evaluate"], { client: "claude", session: "s1", busy: false }).first, false);
  assert.equal(box.pending().length, 1);
  assert.equal(cli(["rotate", "evaluate"], { client: "claude", session: "s9" }).reason, "unbound");

  assert.throws(() => cli(["rotate", "resume"], { client: "claude", session: "s2" }), /--pick/);
  assert.equal(cli(["rotate", "resume"], { client: "claude", session: "s2", predecessor: "s7" }), "");
  const lean = cli(["rotate", "resume"], { client: "claude", session: "s2", predecessor: "s1" });
  assert.match(lean, /# PATHOS · retomada pós-rotação · rot-test/);
  assert.match(lean, /Próximo passo: Rodar a suíte completa de impl/);
  assert.match(lean, /Worktree de origem: .*confirme a pasta/);
  assert.match(lean, /não autoriza ação externa/);
  assert.ok(Buffer.byteLength(lean) <= 12000);
  assert.equal(box.pending().length, 0);
  // Same successor again: same text. Another successor of the same predecessor: nothing.
  assert.equal(cli(["rotate", "resume"], { client: "claude", session: "s2", predecessor: "s1" }), lean);
  assert.equal(cli(["rotate", "resume"], { client: "claude", session: "s3", predecessor: "s1" }), "");
  // The binding moved to the successor; the predecessor is no longer watched.
  assert.equal(cli(["rotate", "evaluate"], { client: "claude", session: "s1", busy: false }).reason, "unbound");
  // The successor is bound but not asked to rotate the head it just resumed.
  const successor = cli(["rotate", "evaluate"], { client: "claude", session: "s2", busy: false });
  assert.equal(successor.action, "none");
  assert.notEqual(successor.reason, "unbound");
  assert.deepEqual(box.mem(["rotate", "status"]).bindings.map(({ stage: id, claimed }) => [id, claimed]), [["impl", true]]);
  assert.match(box.mem(["resume"]), /# PATHOS · rot-test/);
});

test("gates keep requests on doubt: head moved, other agent, conflict, missing proof and ambiguity", (t) => {
  const box = sandbox(t);
  const request = (id, session, client = "claude") => {
    box.mem(["rotate", "watch"], { client, mission: MISSION, stage: id, session });
    return box.mem(["rotate", "evaluate"], { client, session, context: { inputTokens: 190000 }, busy: false });
  };
  const resume = (session, predecessor, client = "claude") => box.mem(["rotate", "resume"], { client, session, predecessor });

  const first = box.checkpoint("impl");
  assert.equal(request("impl", "s1").reason, "context-ceiling");
  box.checkpoint("impl", { parents: [first.revision], next: "Passo novo de outra revisão" });
  const moved = resume("s2", "s1");
  assert.match(moved, /head-moved/);
  assert.doesNotMatch(moved, /Próximo passo/);
  assert.equal(box.pending().length, 1, "a failed gate never consumes the request");

  // A checkpoint written by another agent never authorises this client's rotation.
  const other = box.checkpoint("impl-b", { origin: "codex" });
  assert.deepEqual([request("impl-b", "s4").action, request("impl-b", "s4").problems], ["handoff", ["handoff-other-agent"]]);

  // Conflict after the request: two heads for the stage.
  box.checkpoint("impl-b", { origin: "claude", parents: [other.revision] });
  assert.equal(request("impl-b", "s5").action, "rotate");
  box.checkpoint("impl-b", { origin: "codex", parents: [other.revision], next: "ramo paralelo" });
  const conflict = resume("s6", "s5");
  assert.match(conflict, /stage-conflict/);
  assert.doesNotMatch(conflict, /Próximo passo/);

  // Partial stage: proof present at request time, removed before the clear.
  const evidence = join(box.cwd, "prova.txt");
  writeFileSync(evidence, "ok\n");
  const suite = box.mem(["record"], { file: box.stdin({ id: "suite", kind: "test", state: "pass", scope: MISSION,
    environment: "local", build: "b1", origin: "claude", title: "Suite", detail: "verde",
    evidence: { label: "saída", path: evidence } }) });
  box.checkpoint("impl-c", { build: "b1", environment: "local", proof: suite.revision, ifUnavailable: "Rodar a suíte de novo" });
  assert.equal(request("impl-c", "s7").action, "rotate");
  unlinkSync(evidence);
  const partial = resume("s8", "s7");
  assert.match(partial, /proof-unavailable/);
  assert.doesNotMatch(partial, /Próximo passo/);
  assert.deepEqual(request("impl-c", "s9").problems, ["stage-check-proof"]);

  // One session asked to rotate two stages: ambiguous, nothing consumed, then an explicit pick.
  box.checkpoint("x1", { stageClosed: true });
  box.checkpoint("x2", { stageClosed: true });
  request("x1", "a1");
  request("x2", "a1");
  const before = box.pending().filter((row) => ["x1", "x2"].includes(row.stage));
  assert.equal(before.length, 2);
  const ambiguous = resume("a2", "a1");
  assert.match(ambiguous, /2 pedidos de rotação pendentes/);
  assert.match(ambiguous, /rotate resume --pick <n> --client claude/);
  assert.match(ambiguous, new RegExp("\\[" + before[1].seq + "\\] rot-test"));
  assert.doesNotMatch(ambiguous, /Próximo passo/);
  assert.equal(box.pending().filter((row) => ["x1", "x2"].includes(row.stage)).length, 2);
  const picked = box.mem(["rotate", "resume"], { client: "claude", session: "a3", pick: String(before[1].seq) });
  assert.match(picked, /etapa: x2/);
  assert.match(picked, /Próximo passo: Rodar a suíte completa de x2/);
  assert.deepEqual(box.pending().filter((row) => ["x1", "x2"].includes(row.stage)).map((row) => row.stage), ["x1"]);
});

test("lean resume text alone respects the byte budget", () => {
  const big = stage({ title: "t".repeat(170), detail: "ç".repeat(600), next: "n".repeat(400), run: "r", build: "b" });
  const lean = leanResume({ slug: "p", stage: big, request: { ...big, client: "claude", reason: "stage-closed",
    revision: big.revision }, client: "claude" });
  assert.equal(lean.gate, "pass");
  assert.ok(Buffer.byteLength(lean.text) <= 12000);
  assert.equal(leanResume({ slug: "p", stage: big, request: { ...big, client: "claude", reason: "stage-closed",
    worktree: "/gone" }, client: "claude", worktree: false }).gate, "worktree-missing");
});

test("Claude from C:\\: token binds the window, /clear successor gets its own stage once, probe logs the path", (t) => {
  const box = sandbox(t);
  const impl = box.checkpoint("impl");
  const watch = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });
  assert.equal(watch.claimed, false);
  assert.match(watch.bind, /^pathos-bind-[a-f0-9]{16}$/);

  // A window that never printed the token cannot claim the binding.
  box.transcript("other", { inputTokens: 130000, text: [impl.revision] });
  assert.equal(box.stop("other"), null);

  box.transcript("sess-1", { inputTokens: 130000, text: [watch.bind, "checkpoint " + impl.revision] });
  const stop = box.stop("sess-1");
  assert.match(stop.systemMessage, /pode ser rotacionada \(context-threshold, contexto 65%\)/);
  assert.match(stop.hookSpecificOutput.additionalContext, /Não comece trabalho novo/);
  // The ready notice repeats for the user only, up to three Stops in all, then goes quiet.
  const again = box.stop("sess-1");
  assert.match(again.systemMessage, /pode ser rotacionada/);
  assert.equal(again.hookSpecificOutput, undefined);
  assert.match(box.stop("sess-1").systemMessage, /pode ser rotacionada/);
  assert.equal(box.stop("sess-1"), null);
  // Once claimed, the token is spent: copying it into another transcript gives nothing.
  box.transcript("other", { inputTokens: 130000, text: [watch.bind, impl.revision] });
  assert.equal(box.stop("other"), null);

  // /clear: the successor's transcript names sess-1. The client is still in C:\.
  box.transcript("sess-2", { predecessor: "sess-1" });
  const started = box.start("sess-2");
  assert.equal(started.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(started.hookSpecificOutput.additionalContext, /retomada pós-rotação · rot-test[\s\S]*etapa: impl[\s\S]*Próximo passo/);
  assert.match(started.systemMessage, /retomada enxuta/);
  assert.equal(box.pending().length, 0);
  // Printed already: the first prompt adds nothing; a repeated SessionStart for this successor repeats the same text.
  assert.equal(box.prompt("sess-2"), null);
  assert.equal(box.start("sess-2").hookSpecificOutput.additionalContext, started.hookSpecificOutput.additionalContext);

  // A /clear whose predecessor has no request starts clean, without the general checkpoint.
  box.transcript("sess-3", { predecessor: "sess-unknown" });
  assert.equal(box.send("claude", { hook_event_name: "SessionStart", session_id: "sess-3", source: "clear",
    transcript_path: join(box.sessionDir, "sess-3.jsonl"), cwd: box.cwd }), "");
  // No derived-from line at all: also clean, and the probe records it.
  box.transcript("sess-4");
  assert.equal(box.start("sess-4"), null);
  // Startup in the registered folder keeps the legacy checkpoint.
  assert.match(box.send("claude", { hook_event_name: "SessionStart", session_id: "sess-5", source: "startup", cwd: box.cwd }),
    /# PATHOS · rot-test/);

  const probe = readFileSync(join(process.env.PATHOS_MEMORY_HOME, "autoclear-probe.ndjson"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(probe.map(({ event, derivedFrom, gate }) => [event, derivedFrom, gate ?? null]),
    [["SessionStart", true, "pass"], ["SessionStart", false, null]]);
  assert.doesNotMatch(JSON.stringify(probe), /sess-/);
});

test("two windows in one project each resume their own stage; another registered cwd changes nothing", (t) => {
  const box = sandbox(t);
  const other = join(box.base, "other-project");
  mkdirSync(other);
  box.memIn(other)(["init", "other"]);
  const w1 = box.checkpoint("w1", { stageClosed: true });
  const w2 = box.checkpoint("w2", { stageClosed: true });
  const t1 = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "w1" }).bind;
  const t2 = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "w2" }).bind;
  box.transcript("A", { text: [t1, w1.revision] });
  box.transcript("B", { text: [t2, w2.revision] });
  assert.match(box.stop("B", { cwd: other }).systemMessage, /w2/);
  assert.match(box.stop("A").systemMessage, /w1/);
  assert.equal(box.pending().length, 2);

  box.transcript("A2", { predecessor: "A" });
  box.transcript("B2", { predecessor: "B" });
  const b2 = box.start("B2", { cwd: other }).hookSpecificOutput.additionalContext;
  const a2 = box.start("A2").hookSpecificOutput.additionalContext;
  assert.match(a2, /etapa: w1/);
  assert.doesNotMatch(a2, /w2/);
  assert.match(b2, /retomada pós-rotação · rot-test[\s\S]*etapa: w2/);
  assert.doesNotMatch(b2, /w1/);
  assert.equal(box.pending().length, 0);
});

test("stage switch before Stop, unseen handoff, busy window and two consecutive rotations", (t) => {
  const box = sandbox(t);
  const s1 = box.checkpoint("s1", { stageClosed: true });
  const s2 = box.checkpoint("s2", { stageClosed: true });
  const t1 = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "s1" }).bind;
  const t2 = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "s2" }).bind;

  // The window watched s1, then switched to s2: the latest token in its transcript wins.
  box.transcript("A", { text: [t1, s1.revision, t2] });
  const unseen = box.stop("A");
  assert.match(unseen.systemMessage, /s2 não está pronto \(handoff-not-seen\)/);
  assert.match(unseen.hookSpecificOutput.additionalContext, /pathos session close/);
  assert.equal(box.pending().length, 0);
  box.transcript("A", { text: [t1, s1.revision, t2, s2.revision] });
  assert.equal(box.stop("A", { background_tasks: [{ id: "bg" }] }), null, "busy windows defer");
  assert.match(box.stop("A").systemMessage, /a etapa pathos\/autoclear \/ s2 pode ser rotacionada/);
  assert.deepEqual(box.mem(["rotate", "status"]).bindings.map(({ stage: id }) => id), ["s2"]);

  box.transcript("A2", { predecessor: "A" });
  assert.match(box.start("A2").hookSpecificOutput.additionalContext, /etapa: s2[\s\S]*Rodar a suíte completa de s2/);

  // Second rotation: the successor writes a new handoff, sees it, and hands over again.
  const next = box.checkpoint("s2", { parents: [s2.revision], stageClosed: true, next: "Integrar a segunda rodada" });
  box.transcript("A2", { predecessor: "A", text: ["gravei " + next.revision] });
  assert.match(box.stop("A2").systemMessage, /pode ser rotacionada \(stage-closed\)/);
  box.transcript("A3", { predecessor: "A2" });
  const third = box.start("A3").hookSpecificOutput.additionalContext;
  assert.match(third, /Próximo passo: Integrar a segunda rodada/);
  assert.match(third, new RegExp("Revisão: " + next.revision));
  assert.equal(box.pending().length, 0);
});

test("a crash after the commit is redelivered on the first prompt, once", (t) => {
  const box = sandbox(t);
  const head = box.checkpoint("impl", { stageClosed: true });
  const bind = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" }).bind;
  box.transcript("A", { text: [bind, head.revision] });
  assert.ok(box.stop("A"));
  const file = box.transcript("A2", { predecessor: "A" });
  // In-process SessionStart commits the delivery but never marks it printed (the client died before reading it).
  const lost = rotationHook("claude", "SessionStart", { session_id: "A2", source: "clear", transcript_path: file });
  assert.equal(lost.gate, "pass");
  assert.equal(box.pending().length, 0);
  const redelivered = box.prompt("A2");
  assert.equal(redelivered.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.equal(redelivered.hookSpecificOutput.additionalContext, lost.text);
  assert.equal(box.prompt("A2"), null);
  // Prompts in sessions without a derived-from link never open the store.
  box.transcript("B");
  assert.equal(box.prompt("B"), null);
});

test("Codex and Antigravity: notice on Stop, legacy checkpoint on start, lean resume only by --pick", (t) => {
  const box = sandbox(t);
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c1" })), { decision: "stop" });

  box.checkpoint("cx", { origin: "codex", stageClosed: true });
  box.mem(["rotate", "watch"], { client: "codex", mission: MISSION, stage: "cx", session: "th-1" });
  const codex = JSON.parse(box.send("codex", { hook_event_name: "Stop", session_id: "th-1" }));
  assert.equal(codex.decision, "block");
  assert.match(codex.reason, /avise o usuário/);
  assert.match(codex.systemMessage, /stage-closed/);
  // Repeats reach the user, but never block again: a repeated block would make Codex continue in a loop.
  for (let i = 0; i < 2; i += 1) {
    const repeat = JSON.parse(box.send("codex", { hook_event_name: "Stop", session_id: "th-1" }));
    assert.deepEqual(Object.keys(repeat), ["systemMessage"]);
    assert.match(repeat.systemMessage, /pode ser rotacionada/);
  }
  assert.equal(box.send("codex", { hook_event_name: "Stop", session_id: "th-1" }).trim(), "");
  const startup = JSON.parse(box.send("codex", { hook_event_name: "SessionStart", session_id: "th-2", source: "startup",
    cwd: box.cwd })).hookSpecificOutput.additionalContext;
  assert.match(startup, /^# PATHOS · Norte\n[^\n]+\n\n# PATHOS · rot-test/u);
  assert.doesNotMatch(startup, /retomada pós-rotação/);
  const [request] = box.mem(["rotate", "status"]).pending;
  assert.equal(request.client, "codex");
  assert.ok(startup.includes("pathos memory rotate resume --client codex --session th-2 --pick " + request.seq));
  assert.match(startup, /confirme com o usuário/);
  const cleared = JSON.parse(box.send("codex", { hook_event_name: "SessionStart", session_id: "th-3", source: "clear",
    cwd: box.cwd })).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(cleared, /^# PATHOS · Norte/u);
  assert.ok(cleared.includes("--session th-3 --pick " + request.seq));
  assert.equal(box.mem(["rotate", "status"]).pending.length, 1, "the notice never consumes the request");
  const picked = box.memIn(box.elsewhere)(["rotate", "resume"], { client: "codex", session: "th-2", pick: String(request.seq) });
  assert.match(picked, /Missão: pathos\/autoclear · etapa: cx/);
  assert.match(picked, /Detalhes sob demanda: pathos memory resume --mission pathos\/autoclear --stage cx$/m);
  assert.equal(box.send("codex", { hook_event_name: "Stop", session_id: "th-2" }).trim(), "",
    "the successor of a rotated head is not asked to rotate again");
  assert.equal(box.mem(["rotate", "status"]).pending.filter((row) => row.client === "codex").length, 0);

  box.checkpoint("ag", { origin: "antigravity", stageClosed: true });
  box.mem(["rotate", "watch"], { client: "antigravity", mission: MISSION, stage: "ag", session: "c2" });
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: false })),
    { decision: "stop" });
  const ag = JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: true }));
  assert.equal(ag.decision, "continue");
  assert.match(ag.reason, /rotacionada/);
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: true })),
    { decision: "stop" });
  const agStart = JSON.parse(box.send("antigravity", { hookEventName: "SessionStart", conversationId: "c3",
    workspacePaths: [box.cwd], cwd: undefined })).injectSteps[0].systemMessage.systemMessage;
  assert.doesNotMatch(agStart, /retomada pós-rotação/);
  assert.ok(agStart.includes("pathos memory rotate resume --client antigravity --session c3 --pick "));
  assert.equal(box.pending().length, 1);
});

test("subagents need an agent_id and never feed the main /clear queue", (t) => {
  const box = sandbox(t);
  const child = box.checkpoint("child", { stageClosed: true });
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "child", session: "agent:agent-7" });
  assert.equal(box.send("claude", { hook_event_name: "SubagentStop", session_id: "parent" }), "");
  const sub = JSON.parse(box.send("claude", { hook_event_name: "SubagentStop", session_id: "parent", agent_id: "agent-7" }));
  assert.equal(sub.decision, "block");
  assert.match(sub.reason, new RegExp("rotacionar pathos/autoclear child " + child.revision));
  assert.equal(box.send("claude", { hook_event_name: "SubagentStop", session_id: "parent", agent_id: "agent-7",
    stop_hook_active: true }), "");
  assert.equal(box.pending().length, 0);
  // The parent's /clear never picks up the child's request.
  box.transcript("parent2", { predecessor: "parent" });
  assert.equal(box.start("parent2"), null);
  assert.ok(existsSync(join(process.env.PATHOS_MEMORY_HOME, "state.sqlite")));
});

test("output translation stays silent for none and keeps Antigravity's stop contract", () => {
  assert.equal(rotationHookOutput("claude", "Stop", { action: "none" }), null);
  assert.equal(rotationHookOutput("codex", "Stop", undefined), null);
  assert.deepEqual(rotationHookOutput("antigravity", "Stop", { action: "defer" }), { decision: "stop" });
  const handoff = { action: "handoff", mission: MISSION, stage: "s", reason: "context-ceiling", problems: ["handoff-stale"],
    context: { ratio: 0.9 }, first: true };
  assert.match(rotationHookOutput("codex", "Stop", handoff).reason, /pathos session close/);
  assert.match(rotationHookOutput("claude", "SubagentStop", handoff).reason, /rotacionar pathos\/autoclear s/);
});

test("escalation from context-threshold to context-ceiling warns again once and usage line survives null output", (t) => {
  const box = sandbox(t);
  const impl = box.checkpoint("impl");
  const watch = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });

  box.transcript("sess-esc", { inputTokens: 130000, text: [watch.bind, "checkpoint " + impl.revision] });
  const firstWarn = box.stop("sess-esc");
  assert.match(firstWarn.systemMessage, /context-threshold/);
  assert.match(firstWarn.hookSpecificOutput.additionalContext, /Não comece trabalho novo/);
  assert.match(box.stop("sess-esc").systemMessage, /context-threshold/);

  // Escalating to context-ceiling changes noticeKey, so it warns again in full, repeats, then goes quiet.
  box.transcript("sess-esc", { inputTokens: 180000, text: [watch.bind, "checkpoint " + impl.revision] });
  const ceilingWarn = box.stop("sess-esc");
  assert.match(ceilingWarn.systemMessage, /context-ceiling/);
  assert.match(ceilingWarn.hookSpecificOutput.additionalContext, /Não comece trabalho novo/);
  assert.match(box.stop("sess-esc").systemMessage, /context-ceiling/);
  assert.match(box.stop("sess-esc").systemMessage, /context-ceiling/);
  assert.equal(box.stop("sess-esc"), null);

  // When cwd is enrolled and usage line is active, a silent 2nd Stop still prints the usage line alone.
  const withUsage = box.stop("sess-esc", { cwd: box.cwd });
  assert.ok(withUsage && typeof withUsage.systemMessage === "string");
  assert.match(withUsage.systemMessage, /^PATHOS · /);
  assert.doesNotMatch(withUsage.systemMessage, /pode ser rotacionada/);
  assert.equal(withUsage.hookSpecificOutput, undefined);
});

test("rotate dismiss drops stale requests across clients, updates notices, and preserves other pending requests", (t) => {
  const box = sandbox(t);
  const cli = box.memIn(box.elsewhere);
  assert.match(cli([], { help: true }), /pathos memory rotate dismiss --client <c> --pick <n> \[--reason <text>\]/);

  // Create two pending requests for codex, one for claude, and one for antigravity.
  box.checkpoint("cx-1", { origin: "codex", stageClosed: true });
  box.checkpoint("cx-2", { origin: "codex", stageClosed: true });
  box.checkpoint("cl-1", { origin: "claude", stageClosed: true });
  box.checkpoint("ag-1", { origin: "antigravity", stageClosed: true });

  box.mem(["rotate", "watch"], { client: "codex", mission: MISSION, stage: "cx-1", session: "th-1" });
  box.send("codex", { hook_event_name: "Stop", session_id: "th-1" });
  box.mem(["rotate", "watch"], { client: "codex", mission: MISSION, stage: "cx-2", session: "th-2" });
  box.send("codex", { hook_event_name: "Stop", session_id: "th-2" });

  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "cl-1", session: "cl-s1" });
  cli(["rotate", "evaluate"], { client: "claude", session: "cl-s1", busy: false });

  box.mem(["rotate", "watch"], { client: "antigravity", mission: MISSION, stage: "ag-1", session: "ag-s1" });
  box.send("antigravity", { hookEventName: "Stop", conversationId: "ag-s1", fullyIdle: true });

  const codexPending = box.pending().filter((row) => row.client === "codex");
  const claudePending = box.pending().filter((row) => row.client === "claude");
  const agPending = box.pending().filter((row) => row.client === "antigravity");
  assert.equal(codexPending.length, 2);
  assert.equal(claudePending.length, 1);
  assert.equal(agPending.length, 1);

  // SessionStart notice includes the descartar hint for each pending request.
  const startupBefore = JSON.parse(box.send("codex", { hook_event_name: "SessionStart", session_id: "th-new",
    source: "startup", cwd: box.cwd })).hookSpecificOutput.additionalContext;
  assert.ok(startupBefore.includes("· descartar: pathos memory rotate dismiss --client codex --pick " + codexPending[0].seq));
  assert.ok(startupBefore.includes("· descartar: pathos memory rotate dismiss --client codex --pick " + codexPending[1].seq));

  // leanResume ambiguity text mentions rotate dismiss.
  const ambiguous = leanResume({ slug: "rot-test", client: "codex", pending: 2, requests: codexPending });
  assert.match(ambiguous.text, /pathos memory rotate dismiss --pick <n> --client codex/);

  // Validation errors: missing --pick, boolean --pick, unknown seq, wrong client, invalid reason.
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex" }), /--pick/);
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex", pick: true }), /--pick/);
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex", pick: "99999" }), /No pending rotation request/);
  assert.throws(() => cli(["rotate", "dismiss"], { client: "claude", pick: String(codexPending[0].seq) }), /No pending rotation request/);
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex", pick: String(codexPending[0].seq), reason: "x".repeat(201) }),
    /Invalid or sensitive field: reason/);

  // Dismiss the first codex request from an unregistered folder without --session.
  const dismissed = cli(["rotate", "dismiss"], { client: "codex", pick: String(codexPending[0].seq), reason: "  superseded manually  " });
  assert.deepEqual(dismissed, {
    dismissed: codexPending[0].seq, project: "rot-test", mission: MISSION, stage: "cx-1", client: "codex",
  });

  // Dismissed request is removed from rotate status and SessionStart notice, while the second codex request stays.
  assert.deepEqual(box.pending().filter((row) => row.client === "codex").map((row) => row.seq), [codexPending[1].seq]);
  const startupAfter = JSON.parse(box.send("codex", { hook_event_name: "SessionStart", session_id: "th-new-2",
    source: "startup", cwd: box.cwd })).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(startupAfter, new RegExp("\\[" + codexPending[0].seq + "\\]"));
  assert.ok(startupAfter.includes("· descartar: pathos memory rotate dismiss --client codex --pick " + codexPending[1].seq));

  // Dismissed request cannot be picked by rotate resume --pick, nor dismissed a second time.
  assert.equal(cli(["rotate", "resume"], { client: "codex", session: "th-pick", pick: String(codexPending[0].seq) }), "");
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex", pick: String(codexPending[0].seq) }), /No pending rotation request/);

  // A request already consumed by rotate resume cannot be dismissed afterward.
  const resumed = cli(["rotate", "resume"], { client: "codex", session: "th-pick-2", pick: String(codexPending[1].seq) });
  assert.match(resumed, /etapa: cx-2/);
  assert.throws(() => cli(["rotate", "dismiss"], { client: "codex", pick: String(codexPending[1].seq) }), /No pending rotation request/);

  // Works identically for claude and antigravity (with optional --reason omitted -> null).
  assert.deepEqual(cli(["rotate", "dismiss"], { client: "claude", pick: String(claudePending[0].seq) }), {
    dismissed: claudePending[0].seq, project: "rot-test", mission: MISSION, stage: "cl-1", client: "claude",
  });
  assert.deepEqual(cli(["rotate", "dismiss"], { client: "antigravity", pick: String(agPending[0].seq), reason: "not needed" }), {
    dismissed: agPending[0].seq, project: "rot-test", mission: MISSION, stage: "ag-1", client: "antigravity",
  });
  assert.equal(box.pending().length, 0);

  // Verify SQLite rows: rotate-dismissed recorded, rotate-requested preserved, no extra rotated row.
  const db = new DatabaseSync(join(process.env.PATHOS_MEMORY_HOME, "state.sqlite"), { readOnly: true });
  try {
    const dismissedRows = db.prepare("SELECT payload FROM autoclear WHERE kind='rotate-dismissed' ORDER BY seq").all()
      .map((row) => JSON.parse(row.payload));
    assert.equal(dismissedRows.length, 3);
    assert.deepEqual(dismissedRows.map(({ client, request, reason }) => ({ client, request, reason })), [
      { client: "codex", request: codexPending[0].seq, reason: "superseded manually" },
      { client: "claude", request: claudePending[0].seq, reason: null },
      { client: "antigravity", request: agPending[0].seq, reason: "not needed" },
    ]);
    for (const row of dismissedRows) assert.ok(Number.isFinite(Date.parse(row.at)));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM autoclear WHERE kind='rotate-requested'").get().n, 4);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM autoclear WHERE kind='rotated'").get().n, 1);
  } finally {
    db.close();
  }
});

// Live proof 09/12: Claude Code dropped the first Stop output, and the notice row already marked it as shown.
test("a handoff notice repeats while the same problems persist, up to three Stops", (t) => {
  const box = sandbox(t);
  const watch = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });
  box.transcript("lost", { inputTokens: 130000, text: [watch.bind] });
  const ask = (rest) => box.stop("lost", rest)?.hookSpecificOutput?.additionalContext ?? null;
  assert.match(ask(), /pathos session close[\s\S]*Problemas: stage-missing/);
  // A Stop the hook itself continued neither shows the notice nor spends a repeat.
  assert.equal(ask({ stop_hook_active: true }), null);
  assert.match(ask(), /pathos session close/);
  assert.match(ask(), /pathos session close/);
  assert.equal(box.stop("lost"), null, "three notices, then quiet");
  // A different problem set is a new notice.
  box.checkpoint("impl", { origin: "codex" });
  assert.match(ask(), /Problemas: handoff-not-seen, handoff-other-agent/);
});

// Live proof 2, 09/12: the request was born in a Stop the hook itself continued (stop_hook_active), whose output is
// quiet, and every later Stop saw an existing request, so "pode ser rotacionada" never reached the user.
test("a ready-to-rotate request born in a continued Stop still reaches the user, up to three Stops", (t) => {
  const box = sandbox(t);
  const impl = box.checkpoint("impl");
  const watch = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });
  box.transcript("ready", { inputTokens: 130000, text: [watch.bind, "checkpoint " + impl.revision] });
  assert.equal(box.stop("ready", { stop_hook_active: true }), null);
  assert.equal(box.pending().length, 1, "the request exists before any notice was shown");
  const first = box.stop("ready");
  assert.match(first.systemMessage, /pode ser rotacionada/);
  assert.match(first.hookSpecificOutput.additionalContext, /avise o usuário/);
  assert.equal(first.decision, undefined, "Claude's Stop never blocks for a ready rotation");
  // A continued Stop neither shows nor spends a repeat; the repeats carry only the user line.
  assert.equal(box.stop("ready", { stop_hook_active: true }), null);
  for (let i = 0; i < 2; i += 1) {
    const repeat = box.stop("ready");
    assert.deepEqual(Object.keys(repeat), ["systemMessage"]);
    assert.match(repeat.systemMessage, /pode ser rotacionada/);
  }
  assert.equal(box.stop("ready"), null, "three notices, then quiet");
  assert.equal(box.pending().length, 1, "one request, never duplicated");
});

test("a repeated ready-to-rotate notice never blocks or continues any client", () => {
  const repeat = { action: "rotate", mission: MISSION, stage: "s", reason: "context-threshold", revision: "r-1",
    context: { ratio: 0.7 }, first: false, repeat: true };
  assert.deepEqual(Object.keys(rotationHookOutput("claude", "Stop", repeat)), ["systemMessage"]);
  assert.deepEqual(Object.keys(rotationHookOutput("codex", "Stop", repeat)), ["systemMessage"]);
  assert.equal(rotationHookOutput("claude", "SubagentStop", repeat), null);
  assert.deepEqual(rotationHookOutput("antigravity", "Stop", repeat), { decision: "stop" });
  assert.equal(rotationHookOutput("codex", "Stop", repeat, { stop_hook_active: true }), null);
});

// Live proof 09/12: the successor's base context was already above the threshold, so its first Stop asked to rotate
// the very revision it had just resumed.
test("a rotated successor above the threshold asks again only after it grows and needs a newer handoff", (t) => {
  const box = sandbox(t);
  const impl = box.checkpoint("impl");
  const watch = box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });
  box.transcript("pred", { inputTokens: 130000, text: [watch.bind, "checkpoint " + impl.revision] });
  assert.match(box.stop("pred").systemMessage, /pode ser rotacionada/);
  const successor = (inputTokens, text = [impl.revision]) => box.transcript("succ", { predecessor: "pred", inputTokens, text });
  successor(125000);
  assert.match(box.start("succ").hookSpecificOutput.additionalContext, /retomada pós-rotação/);
  assert.equal(box.pending().length, 0);

  // First Stop at 62% of the 200k fallback ceiling: it records the base and stays quiet.
  assert.equal(box.stop("succ"), null);
  assert.equal(box.pending().length, 0);
  // Grew 35k, under the 25% band (50k): still quiet, even past the hard ratio of a fresh session's threshold.
  successor(160000);
  assert.equal(box.stop("succ"), null);
  // Grew 51k: the head already rotated once, so it asks for a newer handoff instead of rotating it again.
  successor(176000);
  const ask = box.stop("succ");
  assert.match(ask.hookSpecificOutput.additionalContext, /pathos session close[\s\S]*handoff-rotated/);
  assert.equal(box.pending().length, 0);
  // A newer handoff seen by the successor rotates normally.
  const next = box.checkpoint("impl", { parents: [impl.revision], next: "Passo novo da sucessora" });
  successor(176000, [next.revision]);
  assert.match(box.stop("succ").systemMessage, /pode ser rotacionada \(context-ceiling/);
  assert.equal(box.pending().length, 1);
});
