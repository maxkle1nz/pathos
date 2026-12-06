import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { leanResume, rotationDecision, rotationEvent, rotationHookOutput, runMemory } from "../bin/memory.mjs";

const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const MISSION = "pathos/autoclear";

function sandbox(t, slug = "rot-test") {
  const base = mkdtempSync(join(tmpdir(), "pathos-autoclear-"));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = join(base, "memory");
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    rmSync(base, { recursive: true, force: true });
  });
  const mem = (command, rest = {}) => runMemory({ _: ["memory", ...command], ...rest }, cwd);
  const stdin = (value) => {
    const file = join(base, "in-" + Math.random().toString(36).slice(2) + ".json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const checkpoint = (stage, rest = {}) => mem(["checkpoint"], { file: stdin({
    id: stage, scope: MISSION, run: "r1", origin: "claude", title: "Handoff " + stage,
    detail: "Estado completo da etapa", next: "Rodar a suíte completa de " + stage, ...rest,
  }) });
  const send = (client, payload, env = {}) => execFileSync(node, ["--disable-warning=ExperimentalWarning", hook, client], {
    env: { ...process.env, ...env }, encoding: "utf8", input: JSON.stringify({ cwd, ...payload }),
  });
  mem(["init", slug]);
  return { base, cwd, mem, stdin, checkpoint, send };
}

const stage = (rest = {}) => ({ mission: MISSION, stage: "impl", status: "ready", revision: "r-1", origin: "claude",
  at: new Date().toISOString(), ...rest });

test("policy: stage closed or context over threshold; handoff complete and recent; nothing in progress", () => {
  const base = { policy: {}, stage: stage(), client: "claude", closed: false, busy: false, newerInScope: false };
  assert.equal(rotationDecision({ ...base, context: { inputTokens: 100000 } }).action, "none");
  assert.equal(rotationDecision({ ...base, context: {} }).reason, "context-unavailable");
  const threshold = rotationDecision({ ...base, context: { inputTokens: 125000 } });
  assert.deepEqual([threshold.action, threshold.reason, threshold.context.ceilingTokens], ["rotate", "context-threshold", 200000]);
  assert.equal(rotationDecision({ ...base, context: { inputTokens: 180000 } }).reason, "context-ceiling");
  assert.equal(rotationDecision({ ...base, closed: true, context: {} }).reason, "stage-closed");
  // Codex reports its own window; the project policy ceiling wins when configured.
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
  assert.equal(rotationDecision({ ...closed, busy: true }).action, "defer");
  assert.equal(rotationDecision({ ...closed, busy: undefined }).activity, "unknown");
});

test("rotate-requested and rotated share one fixed format and are never external actions", () => {
  const fields = { project: "p", client: "codex", session: "abc", mission: MISSION, stage: "impl", revision: "r",
    reason: "context-threshold", context: { inputTokens: 1, ceilingTokens: 2, ratio: 0.5 } };
  const keys = ["type", "version", "project", "client", "session", "previousSession", "mission", "stage", "revision",
    "reason", "context", "gate", "at", "advisory", "externalAction"];
  for (const type of ["rotate-requested", "rotated"]) {
    const event = rotationEvent(type, fields);
    assert.deepEqual(Object.keys(event), keys);
    assert.deepEqual(Object.keys(event.context), ["inputTokens", "ceilingTokens", "ratio"]);
    assert.equal(event.version, 1);
    assert.equal(event.externalAction, false);
    assert.equal(event.advisory, true);
  }
  assert.throws(() => rotationEvent("deploy", fields));
  assert.throws(() => rotationEvent("rotated", { ...fields, reason: "push" }));
});

test("core flow: watch, close, request once, lean resume within budget, rotated once", (t) => {
  const box = sandbox(t);
  assert.deepEqual(box.mem(["rotate", "policy"], { threshold: "0.6", ceiling: "150000" }).policy.ceilingTokens, 150000);
  assert.equal(box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" }).claimed, false);
  assert.equal(box.mem(["rotate", "evaluate"], { client: "claude", session: "s1", context: { inputTokens: 10 } }).action, "none");
  const head = box.checkpoint("impl", { stageClosed: true, detail: "ç".repeat(590) });
  assert.equal(head.stageClosed, true);
  const decision = box.mem(["rotate", "evaluate"], { client: "claude", session: "s1", busy: false });
  assert.deepEqual([decision.action, decision.reason, decision.first], ["rotate", "stage-closed", true]);
  assert.equal(decision.event.type, "rotate-requested");
  assert.equal(decision.event.revision, head.revision);
  assert.equal(decision.event.externalAction, false);
  assert.notEqual(decision.event.session, "s1");
  const again = box.mem(["rotate", "evaluate"], { client: "claude", session: "s1", busy: false });
  assert.equal(again.first, false);
  assert.equal(box.mem(["rotate", "status"]).pending.length, 1);
  // Another session of the same client is not bound: ambiguity means no action.
  assert.equal(box.mem(["rotate", "evaluate"], { client: "claude", session: "s9" }).reason, "unbound");
  assert.equal(box.mem(["rotate", "resume"], { client: "claude", session: "s2", source: "resume" }), "");
  const lean = box.mem(["rotate", "resume"], { client: "claude", session: "s2", source: "clear" });
  assert.match(lean, /Próximo passo: Rodar a suíte completa de impl/);
  assert.match(lean, /não autoriza ação externa/);
  assert.ok(Buffer.byteLength(lean) <= 12000);
  assert.equal(box.mem(["rotate", "status"]).pending.length, 0);
  assert.equal(box.mem(["rotate", "resume"], { client: "claude", session: "s3", source: "clear" }), "");
  assert.match(box.mem(["resume"]), /# PATHOS · rot-test/);
});

test("lean resume gate: head moved, other agent, conflict, missing proof and multiple requests give no next", (t) => {
  const box = sandbox(t);
  const request = (client = "claude", session = "s1") => {
    box.mem(["rotate", "watch"], { client, mission: MISSION, stage: "impl", session });
    return box.mem(["rotate", "evaluate"], { client, session, context: { inputTokens: 190000 }, busy: false });
  };
  const first = box.checkpoint("impl");
  assert.equal(request().reason, "context-ceiling");
  box.checkpoint("impl", { parents: [first.revision], next: "Passo novo de outra revisão" });
  const moved = box.mem(["rotate", "resume"], { client: "claude", session: "s2", source: "clear" });
  assert.match(moved, /head-moved/);
  assert.doesNotMatch(moved, /Próximo passo/);

  // A checkpoint written by another agent never authorises this client's rotation.
  const other = box.checkpoint("impl-b", { origin: "codex" });
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl-b", session: "s4" });
  const refused = box.mem(["rotate", "evaluate"], { client: "claude", session: "s4", context: { inputTokens: 190000 } });
  assert.deepEqual([refused.action, refused.problems], ["handoff", ["handoff-other-agent"]]);

  // Conflict after the request: two heads for the stage.
  box.checkpoint("impl-b", { origin: "claude", parents: [other.revision] });
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl-b", session: "s5" });
  const rev = box.mem(["status"]).records.find((r) => r.id === "impl-b").revisions[0].revision;
  assert.equal(box.mem(["rotate", "evaluate"], { client: "claude", session: "s5", context: { inputTokens: 190000 } }).action, "rotate");
  box.checkpoint("impl-b", { origin: "codex", parents: [other.revision], next: "ramo paralelo" });
  const conflict = box.mem(["rotate", "resume"], { client: "claude", session: "s6", source: "clear" });
  assert.match(conflict, /stage-conflict/);
  assert.doesNotMatch(conflict, /Próximo passo/);
  assert.ok(rev);

  // Partial stage: proof present at request time, removed before the clear.
  const evidence = join(box.cwd, "prova.txt");
  writeFileSync(evidence, "ok\n");
  const test = box.mem(["record"], { file: box.stdin({ id: "suite", kind: "test", state: "pass", scope: MISSION,
    environment: "local", build: "b1", origin: "claude", title: "Suite", detail: "verde",
    evidence: { label: "saída", path: evidence } }) });
  box.checkpoint("impl-c", { build: "b1", environment: "local", proof: test.revision, ifUnavailable: "Rodar a suíte de novo" });
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl-c", session: "s7" });
  assert.equal(box.mem(["rotate", "evaluate"], { client: "claude", session: "s7", context: { inputTokens: 190000 } }).action, "rotate");
  unlinkSync(evidence);
  const partial = box.mem(["rotate", "resume"], { client: "claude", session: "s8", source: "clear" });
  assert.match(partial, /proof-unavailable/);
  assert.doesNotMatch(partial, /Próximo passo/);
  // With proof missing, evaluate refuses rotation and asks for the handoff instead.
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl-c", session: "s9" });
  assert.deepEqual(box.mem(["rotate", "evaluate"], { client: "claude", session: "s9", context: { inputTokens: 190000 } }).problems,
    ["stage-check-proof"]);

  // Two pending requests for one client: no automatic next step.
  box.checkpoint("x1");
  box.checkpoint("x2");
  for (const [id, session] of [["x1", "a1"], ["x2", "a2"]]) {
    box.mem(["rotate", "watch"], { client: "codex", mission: MISSION, stage: id, session });
  }
  box.mem(["rotate", "close"], { client: "codex", mission: MISSION, stage: "x1" });
  box.mem(["rotate", "close"], { client: "codex", mission: MISSION, stage: "x2" });
  // x1/x2 were written with origin claude: codex gets a handoff request, not a rotation.
  assert.equal(box.mem(["rotate", "evaluate"], { client: "codex", session: "a1" }).action, "handoff");
  box.checkpoint("x1", { origin: "codex", parents: [box.mem(["show", "x1"])[0].revision], stageClosed: true });
  box.checkpoint("x2", { origin: "codex", parents: [box.mem(["show", "x2"])[0].revision], stageClosed: true });
  assert.equal(box.mem(["rotate", "evaluate"], { client: "codex", session: "a1" }).action, "rotate");
  assert.equal(box.mem(["rotate", "evaluate"], { client: "codex", session: "a2" }).action, "rotate");
  const ambiguous = box.mem(["rotate", "resume"], { client: "codex", session: "a3", source: "startup" });
  assert.match(ambiguous, /2 pedidos de rotação pendentes/);
  assert.doesNotMatch(ambiguous, /Próximo passo/);
  assert.equal(box.mem(["rotate", "status"]).pending.length, 0);
});

test("lean resume text alone respects the byte budget", () => {
  const big = stage({ title: "t".repeat(170), detail: "ç".repeat(600), next: "n".repeat(400), run: "r", build: "b" });
  const lean = leanResume({ slug: "p", stage: big, request: { ...big, client: "claude", reason: "stage-closed",
    revision: big.revision }, client: "claude" });
  assert.equal(lean.gate, "pass");
  assert.ok(Buffer.byteLength(lean.text) <= 12000);
});

test("hook translation per client for Stop, SubagentStop and SessionStart", (t) => {
  const box = sandbox(t);
  const claudeHome = join(box.base, "claude-home");
  const sessionDir = join(claudeHome, "projects", "p");
  mkdirSync(sessionDir, { recursive: true });
  const transcript = join(sessionDir, "sess-1.jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-test",
    usage: { input_tokens: 10, cache_read_input_tokens: 129990, output_tokens: 5 } } }) + "\n");
  const env = { CLAUDE_CONFIG_DIR: claudeHome };

  // Unbound sessions keep the legacy output.
  assert.equal(box.send("claude", { hook_event_name: "Stop", session_id: "sess-1" }, env), "");
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c1" })), { decision: "stop" });

  box.checkpoint("impl");
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl" });
  const stop = JSON.parse(box.send("claude", { hook_event_name: "Stop", session_id: "sess-1", transcript_path: transcript,
    background_tasks: [] }, env));
  assert.match(stop.systemMessage, /pode ser rotacionada \(context-threshold, contexto 65%\)/);
  assert.match(stop.hookSpecificOutput.additionalContext, /Não comece trabalho novo/);
  const repeat = JSON.parse(box.send("claude", { hook_event_name: "Stop", session_id: "sess-1", transcript_path: transcript,
    background_tasks: [] }, env));
  assert.deepEqual(Object.keys(repeat), ["systemMessage"]);
  // Busy: a background task defers rotation; nothing is emitted.
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "impl", session: "sess-2" });
  assert.equal(box.send("claude", { hook_event_name: "Stop", session_id: "sess-2", background_tasks: [{ id: "x" }] }), "");

  const start = JSON.parse(box.send("claude", { hook_event_name: "SessionStart", session_id: "sess-3", source: "clear" }));
  assert.match(start.hookSpecificOutput.additionalContext, /retomada pós-rotação[\s\S]*Próximo passo/);
  assert.match(start.systemMessage, /retomada enxuta/);
  const full = JSON.parse(box.send("claude", { hook_event_name: "SessionStart", session_id: "sess-4", source: "clear" }));
  assert.match(full.hookSpecificOutput.additionalContext, /^# PATHOS · rot-test/);

  // Codex: closed stage, block once with a continuation reason, then only the user notice.
  box.checkpoint("cx", { origin: "codex", stageClosed: true });
  box.mem(["rotate", "watch"], { client: "codex", mission: MISSION, stage: "cx", session: "th-1" });
  const codex = JSON.parse(box.send("codex", { hook_event_name: "Stop", session_id: "th-1" }));
  assert.equal(codex.decision, "block");
  assert.match(codex.reason, /avise o usuário/);
  assert.match(codex.systemMessage, /stage-closed/);
  assert.equal(JSON.parse(box.send("codex", { hook_event_name: "Stop", session_id: "th-1" })).decision, undefined);
  assert.match(JSON.parse(box.send("codex", { hook_event_name: "SessionStart", session_id: "th-2", source: "startup" }))
    .hookSpecificOutput.additionalContext, /Missão: pathos\/autoclear · etapa: cx/);

  // Antigravity: continue once with reason, stop when not idle, lean resume without source.
  box.checkpoint("ag", { origin: "antigravity", stageClosed: true });
  box.mem(["rotate", "watch"], { client: "antigravity", mission: MISSION, stage: "ag", session: "c2" });
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: false })),
    { decision: "stop" });
  const ag = JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: true }));
  assert.equal(ag.decision, "continue");
  assert.match(ag.reason, /rotacionada/);
  assert.deepEqual(JSON.parse(box.send("antigravity", { hookEventName: "Stop", conversationId: "c2", fullyIdle: true })),
    { decision: "stop" });
  assert.match(JSON.parse(box.send("antigravity", { hookEventName: "SessionStart", conversationId: "c3" }))
    .injectSteps[0].systemMessage.systemMessage, /etapa: ag/);

  // Subagent: the child is told to return "rotacionar <mission> <stage> <revision>".
  const child = box.checkpoint("child", { stageClosed: true });
  box.mem(["rotate", "watch"], { client: "claude", mission: MISSION, stage: "child", session: "agent-7" });
  const sub = JSON.parse(box.send("claude", { hook_event_name: "SubagentStop", session_id: "parent", agent_id: "agent-7" }));
  assert.equal(sub.decision, "block");
  assert.match(sub.reason, new RegExp("rotacionar pathos/autoclear child " + child.revision));
  assert.equal(box.send("claude", { hook_event_name: "SubagentStop", session_id: "parent", agent_id: "agent-7",
    stop_hook_active: true }), "");
});

test("output translation stays silent for none and keeps Antigravity's stop contract", () => {
  assert.equal(rotationHookOutput("claude", "Stop", { action: "none" }), null);
  assert.equal(rotationHookOutput("codex", "Stop", undefined), null);
  assert.deepEqual(rotationHookOutput("antigravity", "Stop", { action: "defer" }), { decision: "stop" });
  const handoff = { action: "handoff", mission: MISSION, stage: "s", reason: "context-ceiling", problems: ["handoff-stale"],
    context: { ratio: 0.9 }, first: true };
  assert.match(rotationHookOutput("codex", "Stop", handoff).reason, /grave agora o checkpoint/);
  assert.match(rotationHookOutput("claude", "SubagentStop", handoff).reason, /rotacionar pathos\/autoclear s/);
});
