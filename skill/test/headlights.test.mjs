import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  attachFacts, chunkTurns, compactDetail, dedupe, parseTranscript, renderTurn,
  askedTail, shouldRollHeadlight, sliceSafe, STOP_MIN_AGE_MS, STOP_MIN_BYTES, stripUserText, validateMoments,
} from "../bin/memory-headlight.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const installer = fileURLToPath(new URL("../bin/memory-install.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];
const line = (obj) => JSON.stringify(obj) + "\n";
const claudeUser = (content, extra = {}) => line({ type: "user", timestamp: extra.at ?? "2026-12-07T10:00:00.000Z", message: { role: "user", content }, ...extra });
const claudeAssistant = (text, at = "2026-12-07T10:00:00.000Z") => line({ type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text }] } });

function claudeFixture() {
  return [
    claudeAssistant("Posso seguir com a migração.\n❓ **Decisão sua:** migrar as tabelas 40 e 42 agora?\n" + "detalhe ".repeat(100), "2026-12-07T10:00:00.000Z"),
    claudeUser("perfeito, vai", { at: "2026-12-07T10:01:00.000Z" }),
    claudeAssistant("Migrando as tabelas 40 e 42 agora. " + "x".repeat(400), "2026-12-07T10:01:30.000Z"),
    line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } }),
    claudeUser([{ type: "tool_result", tool_use_id: "t1", content: "TOOL OUTPUT SHOULD VANISH" }]),
    claudeUser("This session is being continued from a previous conversation that ran out of context. SUMMARY"),
    claudeUser("META ENTRY SHOULD VANISH", { isMeta: true }),
    claudeUser("Base directory for this skill: C:/skills/x\nSKILL BODY SHOULD VANISH"),
    claudeUser("<task-notification><task-id>a</task-id>TASK SHOULD VANISH</task-notification>"),
    claudeUser("[SYSTEM NOTIFICATION] NOTIFICATION SHOULD VANISH"),
    claudeUser("[Subagent finished] SUBAGENT SHOULD VANISH"),
    claudeUser("<agent-message from=\"x\">AGENT MESSAGE SHOULD VANISH</agent-message>"),
    claudeUser("<command-name>/clear</command-name>\n<command-message>clear</command-message>"),
    claudeUser("<local-command-stdout>LOCAL OUTPUT SHOULD VANISH</local-command-stdout>"),
    claudeUser("<pasted_content id=\"7\">PASTED SHOULD VANISH</pasted_content id=\"7\">"),
    claudeUser([{ type: "text", text: "<pasted_content id=\"3\">LOG LINE PASTED</pasted_content id=\"3\">\npara de rodar tudo mano<system-reminder>REMINDER SHOULD VANISH</system-reminder>" }],
      { at: "2026-12-07T10:05:00.000Z" }),
    claudeAssistant("Entendido, rodo só o que mexeu.", "2026-12-07T10:05:30.000Z"),
  ].join("");
}

function codexFixture() {
  const item = (payload, at = "2026-12-07T11:00:00.000Z") => line({ timestamp: at, type: "response_item", payload });
  const msg = (role, text, at) => item({ type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] }, at);
  return [
    line({ timestamp: "2026-12-07T11:00:00.000Z", type: "session_meta", payload: { id: "01a248ff-c2a8-7bf3-89eb-59f7a84ae499" } }),
    msg("developer", "You are Codex. DEVELOPER SHOULD VANISH"),
    msg("user", "# AGENTS.md instructions\n\n<INSTRUCTIONS>AGENTS SHOULD VANISH</INSTRUCTIONS>"),
    msg("user", "<environment_context>\n<cwd>C:\\x</cwd>\n</environment_context>"),
    msg("assistant", "Quer que eu delegue a revisão?", "2026-12-07T11:01:00.000Z"),
    msg("user", "sim, sempre delegue revisão pro carbon", "2026-12-07T11:02:00.000Z"),
    item({ type: "function_call", name: "shell", arguments: "{\"cmd\":\"ls\"}" }),
    item({ type: "function_call_output", output: "FUNCTION OUTPUT SHOULD VANISH" }),
    msg("assistant", "Delegando ao Carbon.", "2026-12-07T11:03:00.000Z"),
  ].join("");
}

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-headlights-"));
  // Detached headlight runs may still hold the folder briefly on Windows.
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const home = join(base, "memory");
  const cwd = join(base, "project");
  const claudeHome = join(base, "claude-home");
  const codexHome = join(base, "codex-home");
  mkdirSync(cwd);
  const env = { ...process.env, PATHOS_MEMORY_HOME: home, LOCALAPPDATA: join(base, "appdata"), CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome };
  for (const name of ["CEREBRAS_API_KEY", "PATHOS_CEREBRAS_MOCK", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID"]) {
    delete env[name];
  }
  const file = (name, body) => {
    const path = join(base, name);
    writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body), "utf8");
    return path;
  };
  const run = (command, extraEnv = {}) => {
    const res = spawnSync(node, [...nodeArgs, cli, ...command], { env: { ...env, ...extraEnv }, cwd, encoding: "utf8" });
    return res;
  };
  return { base, home, cwd, claudeHome, codexHome, env, file, run };
}

test("Claude parser keeps user words with [asked]/[reacted] context and drops injected, tool and pasted text", () => {
  const turns = parseTranscript(claudeFixture(), "claude");
  assert.equal(turns.length, 2);
  assert.equal(turns[0].user, "perfeito, vai");
  assert.match(turns[0].asked, /^❓ \*\*Decisão sua:\*\* migrar as tabelas 40 e 42 agora\?\n…/, "decision line kept even outside the 500-char tail");
  assert.ok(turns[0].asked.length <= 560);
  assert.match(turns[0].reacted, /^Migrando as tabelas 40 e 42 agora\./);
  assert.ok(turns[0].reacted.length <= 251);
  assert.equal(turns[1].user, "[pasted block removed]\npara de rodar tudo mano");
  assert.equal(turns[1].reacted, "Entendido, rodo só o que mexeu.");
  const text = chunkTurns(turns).map((chunk) => chunk.text).join("");
  for (const gone of ["TOOL OUTPUT", "SUMMARY", "META ENTRY", "SKILL BODY", "TASK SHOULD", "NOTIFICATION SHOULD", "SUBAGENT SHOULD",
    "AGENT MESSAGE", "/clear", "LOCAL OUTPUT", "PASTED SHOULD", "LOG LINE PASTED", "REMINDER SHOULD"]) {
    assert.ok(!text.includes(gone), gone + " must be dropped");
  }
});

test("Codex parser reads rollout messages and drops developer, AGENTS.md, environment and tool items", () => {
  const turns = parseTranscript(codexFixture(), "codex");
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, "sim, sempre delegue revisão pro carbon");
  assert.equal(turns[0].asked, "Quer que eu delegue a revisão?");
  assert.equal(turns[0].reacted, "Delegando ao Carbon.");
  assert.doesNotMatch(renderTurn(turns[0]), /SHOULD VANISH/);
});

test("[changed] facts attach after the user message that preceded them, inside the slice window", () => {
  const turns = parseTranscript(claudeFixture(), "claude");
  const attached = attachFacts(turns, [
    { at: "2026-12-07T09:00:00.000Z", text: "decision too-early [user]: antes" },
    { at: "2026-12-07T10:02:00.000Z", text: "decision migrar [alpha]: Migrar 40 e 42" },
    { at: "2026-12-07T10:05:10.000Z", text: "checkpoint alpha/m [alpha]: Testes focados" },
    { at: "2026-12-07T12:00:00.000Z", text: "decision too-late [user]: depois" },
  ]);
  assert.equal(attached, 2);
  assert.match(renderTurn(turns[0]), /\[user\] perfeito, vai\n\[changed\] 2026-12-07T10:02Z decision migrar \[alpha\]: Migrar 40 e 42\n\[reacted\]/);
  assert.match(renderTurn(turns[1]), /\[changed\] 2026-12-07T10:05Z checkpoint alpha\/m/);
});

test("moments need a literal user quote, no secrets, and are deduped across chunks", () => {
  const turns = [{ user: "para de rodar tudo a cada passo mano", asked: "vou rodar a suíte toda", changed: [] }];
  const { kept, rejected } = validateMoments([
    { quote: "para de rodar tudo", kind: "correction", novelty: "new", observation: "Stopped full runs.", effect: "Run focused tests." },
    { quote: "vou rodar a suíte toda", kind: "style", novelty: "new", observation: "Quoted the assistant.", effect: "x" },
    { quote: "rodar tudo sempre", kind: "style", novelty: "new", observation: "Paraphrase.", effect: "x" },
    { quote: "mano", kind: "mood", novelty: "new", observation: "token=abcdef123456", effect: "x" },
    { quote: "mano", kind: "unknown", novelty: "new", observation: "o", effect: "e" },
  ], turns);
  assert.equal(kept.length, 1);
  assert.deepEqual(rejected.map((r) => r.reason), [
    "quote is not a literal substring of a user turn", "quote is not a literal substring of a user turn",
    "sensitive or missing field", "unknown kind",
  ]);
  const seen = new Set();
  assert.equal(dedupe(kept, seen).length, 1);
  assert.equal(dedupe([{ ...kept[0], quote: "Para de rodar  tudo!" }], seen).length, 0, "normalized duplicate from a later chunk");
});

test("headlight records only grounded commitments and deduplicates open promises across scopes", (t) => {
  const box = sandbox(t);
  const agentQuote = "Vou conferir o replay.";
  const userQuote = "Eu vou  separar os clipes.";
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl",
    claudeAssistant(agentQuote) + claudeUser(userQuote) + claudeAssistant("Vou publicar a agenda."));
  const commitment = (quote, by, observation) => ({ quote, by, observation, kind: "commitment", novelty: "new", effect: "Acompanhar até concluir." });
  const mock = box.file("commitments.json", { responses: [{ moments: [
    commitment(agentQuote, "agent", "Conferir o replay"),
    commitment(userQuote, "user", "Separar os clipes"),
    commitment("Vou publicar a agenda.", "agent", "PUBLICAR  A AGENDA"),
    commitment("Vou publicar a agenda.", "agent", "Conferir  o replay"),
    commitment("Vou revisar a transmissão.", "agent", "Revisar a transmissão"),
    commitment(userQuote, "agent", "Separar clipes pelo agente"),
    commitment("Eu vou separar os clipes.", "user", "Frase reescrita"),
    commitment(agentQuote, "agent", "Guardar token=synthetic-secret"),
  ] }] });
  const json = (args, env) => {
    const result = box.run(args, env);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const list = (...flags) => json(["memory", "promises", ...flags, "--json"]);
  json(["memory", "init", "headlight-promises"]);
  const manual = json(["memory", "promise", "Publicar a agenda"]);
  const args = ["memory", "headlight", "--transcript", transcript, "--client", "claude", "--json"];
  const env = { PATHOS_CEREBRAS_MOCK: mock };
  assert.equal(json([...args, "--dry-run"], env).rejected, 4);
  assert.deepEqual(list("--user"), []);
  const report = json(args, env);
  assert.equal(report.moments, 4);
  assert.equal(report.rejected, 4);
  const promises = list("--user");
  assert.deepEqual(promises.map(({ title, by, quote }) => ({ title, by, quote })).sort((a, b) => a.by.localeCompare(b.by)), [
    { title: "Conferir o replay", by: "agent", quote: agentQuote },
    { title: "Separar os clipes", by: "user", quote: userQuote },
  ]);
  assert.ok(promises.every(({ project, detail }) => project === "_user" && detail === "capturado pelo headlight " + report.stored.id));
  assert.deepEqual(list().map(({ id }) => id), [manual.id]);
  const draft = box.run(["memory", "sintonia", "draft", "--user", "--json"], env);
  assert.equal(draft.status, 1);
  assert.match(draft.stderr, /No headlights to draft from/);
});

test("headlight CLI stores one _user event per run, resumes from the offset, and dry-run stores nothing", (t) => {
  const box = sandbox(t);
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture());
  const mock = box.file("mock.json", { responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Duplicate.", effect: "x" },
    { quote: "invented words", kind: "style", novelty: "new", observation: "Not literal.", effect: "x" },
  ] }] });
  const args = ["memory", "headlight", "--transcript", transcript, "--client", "claude", "--json"];
  const dry = box.run([...args, "--dry-run"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(dry.status, 0, dry.stderr);
  const dryReport = JSON.parse(dry.stdout);
  assert.equal(dryReport.dryRun, true);
  assert.equal(dryReport.moments, 1);
  assert.equal(dryReport.rejected, 1);
  assert.ok(dryReport.estimate.inputTokens > 0 && dryReport.usage.costUSD > 0);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false, "dry run never writes the store");

  const first = JSON.parse(box.run(args, { PATHOS_CEREBRAS_MOCK: mock }).stdout);
  assert.equal(first.stored.id, "headlight-97c51d35-1");
  assert.equal(first.estimate.turns, 2);
  const db = new DatabaseSync(join(box.home, "state.sqlite"), { readOnly: true });
  const show = db.prepare("SELECT payload FROM events WHERE project='_user'").all().map((row) => JSON.parse(row.payload));
  db.close();
  assert.equal(show[0].kind, "reference");
  assert.match(show[0].title, /^Headlight \d{4}-\d\d-\d\d · 1 momento$/);
  assert.match(show[0].detail, /approval: Approved migrating tables 40 and 42/);
  assert.deepEqual(JSON.parse(readFileSync(show[0].evidence.path, "utf8")).moments.map((m) => m.quote), ["perfeito, vai"]);

  const again = JSON.parse(box.run(args, { PATHOS_CEREBRAS_MOCK: mock }).stdout);
  assert.equal(again.estimate.turns, 0, "nothing new after the stored offset");
  assert.equal(again.stored, null);

  appendFileSync(transcript, claudeAssistant("Quer que eu delegue?", "2026-12-07T10:10:00.000Z") +
    claudeUser("sim, delega e vai abrindo outra frente", { at: "2026-12-07T10:11:00.000Z" }));
  const mock2 = box.file("mock2.json", { responses: [{ moments: [
    { quote: "delega e vai abrindo outra frente", kind: "energy", novelty: "confirms", observation: "Pushed parallel fronts.", effect: "Delegate and open another front." },
  ] }] });
  const third = JSON.parse(box.run(args, { PATHOS_CEREBRAS_MOCK: mock2 }).stdout);
  assert.equal(third.estimate.turns, 1, "only the appended slice is processed");
  assert.equal(third.stored.id, "headlight-97c51d35-2");
});

test("headlight with several moments stores one _user event whose detail stays on one line", (t) => {
  const box = sandbox(t);
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture() +
    claudeAssistant("Quer que eu delegue?", "2026-12-07T10:10:00.000Z") +
    claudeUser("sim, delega e vai abrindo outra frente", { at: "2026-12-07T10:11:00.000Z" }) +
    claudeAssistant("Os testes passaram.", "2026-12-07T10:12:00.000Z") +
    claudeUser("cara, isso tá ficando lindo", { at: "2026-12-07T10:13:00.000Z" }));
  const mock = box.file("mock.json", { responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
    { quote: "para de rodar tudo mano", kind: "correction", novelty: "confirms", observation: "Stopped full-suite reruns.", effect: "Run only touched tests." },
    { quote: "delega e vai abrindo outra frente", kind: "energy", novelty: "new", observation: "Pushed parallel fronts.", effect: "Delegate and open another front." },
    { quote: "isso tá ficando lindo", kind: "mood", novelty: "new", observation: "Said the work\u0007 looks‮ great.", effect: "Keep the pace." },
  ] }] });
  const res = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.moments, 4);
  assert.equal(report.stored.id, "headlight-97c51d35-1");

  const db = new DatabaseSync(join(box.home, "state.sqlite"), { readOnly: true });
  const stored = db.prepare("SELECT payload FROM events WHERE project='_user'").all().map((row) => JSON.parse(row.payload))
    .filter((event) => event.id.startsWith("headlight-"));
  db.close();
  assert.equal(stored.length, 1);
  assert.match(stored[0].title, /^Headlight \d{4}-\d\d-\d\d · 4 momentos$/);
  assert.equal(stored[0].detail, "approval: Approved migrating tables 40 and 42. · correction (confirms): Stopped full-suite reruns. · " +
    "energy: Pushed parallel fronts. · mood: Said the work looks great.");
  assert.equal(JSON.parse(readFileSync(stored[0].evidence.path, "utf8")).moments.length, 4);

  const many = Array.from({ length: 10 }, (_, i) => ({ kind: "style", novelty: "new", observation: "Observation " + i + " " + "x".repeat(120) }));
  const detail = compactDetail(many);
  assert.ok(detail.length <= 600 && detail.endsWith(" · …"));
  assert.doesNotMatch(detail, /[\u0000-\u001f]/);
});

test("headlight refuses a run above the token cap unless --max-tokens allows it", (t) => {
  const box = sandbox(t);
  const transcript = box.file("s.jsonl", claudeFixture());
  const mock = box.file("mock.json", { responses: [{ moments: [] }] });
  const res = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--dry-run", "--max-tokens", "10"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /exceeds the cap of 10/);
});

test("PreCompact spawns headlight detached without blocking, and is a no-op without a credential", async (t) => {
  const box = sandbox(t);
  const transcript = box.file("abcdef12-0000-4000-8000-000000000000.jsonl", claudeFixture());
  const payload = JSON.stringify({ hook_event_name: "PreCompact", session_id: "abcdef12-0000-4000-8000-000000000000", transcript_path: transcript, cwd: box.cwd });

  const none = spawnSync(node, [...nodeArgs, hook, "claude"], { env: box.env, input: payload, encoding: "utf8" });
  assert.equal(none.status, 0);
  assert.equal(existsSync(join(box.home, "headlights")), false, "no credential: nothing spawned, nothing logged");
  assert.doesNotMatch(none.stdout, /headlight/i);

  const mock = box.file("mock.json", { delayMs: 2500, responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved the migration.", effect: "Go on 'vai'." },
  ] }] });
  for (const client of ["claude", "codex"]) {
    const started = Date.now();
    const out = execFileSync(node, [...nodeArgs, hook, client], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
    assert.ok(Date.now() - started < 2400, client + ": hook returned before the 2.5 s mock call finished");
    assert.doesNotMatch(out, /headlight/i, client + ": nothing on stdout");
  }
  const offsets = join(box.home, "headlights", "offsets.json");
  for (let i = 0; i < 60 && !existsSync(offsets); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(existsSync(offsets), "background run finished and saved its offset");
  const log = join(box.home, "headlights", "hook.log");
  // Both detached runs (claude and codex) end: one stores, the other stores or reports the session lock.
  for (let i = 0; i < 60 && (readFileSync(log, "utf8").match(/^Headlight/gm) ?? []).length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.ok(existsSync(join(box.home, "headlights", "hook.log")));
});

test("sintonia draft reads the card and headlights, retries an oversized card, and never stores", (t) => {
  const box = sandbox(t);
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture());
  const card = box.file("card.md", "Escreve rápido: \"vai\" = aprovação.\nNão imite a gíria.");
  box.run(["memory", "init", "alpha"]);
  assert.equal(box.run(["memory", "sintonia", "set", "--user", "--file", card]).status, 0);
  const mock = box.file("mock.json", { responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "confirms", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
  ] }] });
  assert.equal(box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude"], { PATHOS_CEREBRAS_MOCK: mock }).status, 0);
  const draftMock = box.file("draft.json", { responses: [
    { card: "x".repeat(1500), changes: ["too long"] },
    { card: "Escreve rápido: \"vai\" = aprovação.\nEstado em 2026-12-07: animado.\nNão imite a gíria.", changes: ["Estado atualizado."] },
  ] });
  const res = box.run(["memory", "sintonia", "draft", "--user", "--since-card", "--json"], { PATHOS_CEREBRAS_MOCK: draftMock });
  assert.equal(res.status, 0, res.stderr);
  const draft = JSON.parse(res.stdout);
  assert.equal(draft.withinLimit, true);
  assert.match(draft.card, /Estado em 2026-12-07/);
  assert.deepEqual(draft.changes, ["Estado atualizado."]);
  assert.equal(draft.moments, 1);
  const shown = box.run(["memory", "sintonia", "show", "--user", "--history"]).stdout;
  assert.equal(shown.split("---").length, 1, "draft did not store a new card revision");
});

test("non-dry-run headlight failure records last-error.json and a later successful write clears it", (t) => {
  const box = sandbox(t);
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture());
  const mock = box.file("mock.json", { responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
  ] }] });
  const errFile = join(box.home, "headlights", "last-error.json");

  // Dry-run failure never records last-error.json.
  const dryFail = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--dry-run", "--max-tokens", "10"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(dryFail.status, 1);
  assert.equal(existsSync(errFile), false);

  // Real run failure records last-error.json with bounded message.
  const longCard = join(box.base, "missing-" + "x".repeat(250) + ".md");
  const longFail = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--card", longCard], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(longFail.status, 1);
  assert.equal(existsSync(errFile), true);
  const longErr = JSON.parse(readFileSync(errFile, "utf8"));
  assert.equal(longErr.session, "97c51d35");
  assert.equal(longErr.client, "claude");
  assert.ok(Number.isFinite(Date.parse(longErr.at)));
  assert.equal(longErr.message.length, 200);

  // Sensitive failure message is replaced rather than persisted.
  const secretCard = join(box.base, "token=abcdef123456.md");
  const secretFail = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--card", secretCard], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(secretFail.status, 1);
  const secretErr = JSON.parse(readFileSync(errFile, "utf8"));
  assert.equal(secretErr.message, "erro com conteúdo sensível omitido");

  // Dry-run success does not clear an existing last-error.json.
  const dryOk = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--dry-run"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(dryOk.status, 0);
  assert.equal(existsSync(errFile), true);

  // Subsequent successful non-dry-run clears last-error.json.
  const ok = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(existsSync(errFile), false);
});

test("SessionStart surfaces last-error.json once for claude and codex and survives malformed files", (t) => {
  const box = sandbox(t);
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture());
  const mock = box.file("mock.json", { responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
  ] }] });
  const sendStart = (client) => {
    const out = execFileSync(node, [...nodeArgs, hook, client], {
      env: box.env, encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "new-session", source: "startup", cwd: box.cwd }),
    });
    if (!out.trim()) return "";
    const parsed = JSON.parse(out);
    return client === "antigravity" ? parsed.injectSteps[0].systemMessage.systemMessage : parsed.hookSpecificOutput.additionalContext;
  };

  // No last-error.json: nothing injected.
  for (const client of ["claude", "codex"]) {
    assert.doesNotMatch(sendStart(client), /Último headlight falhou/);
  }

  // Trigger a failure to create last-error.json.
  const fail = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--max-tokens", "10"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(fail.status, 1);

  for (const client of ["claude", "codex"]) {
    const ctx = sendStart(client);
    const lines = ctx.split("\n").filter((l) => l.includes("Último headlight falhou"));
    assert.equal(lines.length, 1, client + ": exactly one warning line");
    assert.match(lines[0], /^⚠ Último headlight falhou em \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z \(sessão 97c51d35\): Estimated input \d+ tokens exceeds the cap of 10; pass --max-tokens N to allow it\. Refaça com: pathos memory headlight --transcript .+ --client claude --session 97c51d35-070a-43fb-9e1f-ed16dfbfbe07$/);
  }
  assert.doesNotMatch(sendStart("antigravity"), /Último headlight falhou/);

  // Malformed last-error.json never crashes SessionStart.
  writeFileSync(join(box.home, "headlights", "last-error.json"), "{broken json", "utf8");
  for (const client of ["claude", "codex"]) {
    assert.doesNotMatch(sendStart(client), /Último headlight falhou/);
  }
});

test("shouldRollHeadlight covers all 4 (a)x(b) cases with and without saved offsets", (t) => {
  const box = sandbox(t);
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = box.home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
  });

  const sid = "11111111-2222-4333-8444-555555555555";
  const transcript = join(box.base, `${sid}.jsonl`);
  const writeBytes = (n) => writeFileSync(transcript, Buffer.alloc(n, 0x61));

  // No saved offset: falls back to total size >= 256 KB and counts missing timestamp as eligible.
  writeBytes(STOP_MIN_BYTES - 1);
  assert.equal(shouldRollHeadlight("claude", transcript, sid), false);
  writeBytes(STOP_MIN_BYTES);
  assert.equal(shouldRollHeadlight("claude", transcript, sid), true);
  assert.equal(shouldRollHeadlight("codex", transcript, sid), true);
  assert.equal(shouldRollHeadlight("antigravity", transcript, sid), false);
  assert.equal(shouldRollHeadlight("claude", join(box.base, "missing.jsonl"), sid), false);

  // Saved offset + timestamp: test all 4 combinations of (a) >= 256 KB new bytes x (b) >= 45 min age.
  const offset = 1024;
  const savedAt = "2026-12-07T10:00:00.000Z";
  const baseMs = Date.parse(savedAt);
  mkdirSync(join(box.home, "headlights"), { recursive: true });
  writeFileSync(join(box.home, "headlights", "offsets.json"), JSON.stringify({
    [`claude:${sid}`]: { offset, at: savedAt },
    [`codex:${sid}`]: { offset },
  }));

  writeBytes(offset + STOP_MIN_BYTES - 1);
  assert.equal(shouldRollHeadlight("claude", transcript, sid, baseMs + STOP_MIN_AGE_MS - 1000), false, "!bytes && !age");
  assert.equal(shouldRollHeadlight("claude", transcript, sid, baseMs + STOP_MIN_AGE_MS), false, "!bytes && age");

  writeBytes(offset + STOP_MIN_BYTES);
  assert.equal(shouldRollHeadlight("claude", transcript, sid, baseMs + STOP_MIN_AGE_MS - 1000), false, "bytes && !age");
  assert.equal(shouldRollHeadlight("claude", transcript, sid, baseMs + STOP_MIN_AGE_MS), true, "bytes && age");
  assert.equal(shouldRollHeadlight("codex", transcript, sid, baseMs), true, "saved offset without .at is eligible");

  // A recent failure for the same session holds the roll for 45 min, so a stuck slice is not paid for at every Stop.
  const lastError = join(box.home, "headlights", "last-error.json");
  writeFileSync(lastError, JSON.stringify({ at: savedAt, client: "codex", session: sid.slice(0, 8), sessionId: sid, message: "x" }));
  assert.equal(shouldRollHeadlight("codex", transcript, sid, baseMs + STOP_MIN_AGE_MS - 1000), false, "recent failure holds");
  assert.equal(shouldRollHeadlight("codex", transcript, sid, baseMs + STOP_MIN_AGE_MS), true, "old failure no longer holds");
  assert.equal(shouldRollHeadlight("claude", transcript, sid, baseMs + STOP_MIN_AGE_MS), true, "failure of another client does not hold");
  writeFileSync(lastError, JSON.stringify({ at: savedAt, client: "codex", session: "deadbeef", sessionId: "deadbeef-0000-4000-8000-000000000000", message: "x" }));
  assert.equal(shouldRollHeadlight("codex", transcript, sid, baseMs + 1000), true, "failure of another session does not hold");
});

test("SessionEnd spawns headlight silently only for claude and exits 0", async (t) => {
  const box = sandbox(t);
  const sid = "abcdef12-0000-4000-8000-000000000001";
  const transcript = box.file(`${sid}.jsonl`, claudeFixture());
  const payload = JSON.stringify({ hook_event_name: "SessionEnd", session_id: sid, transcript_path: transcript, cwd: box.cwd });

  const noCred = spawnSync(node, [...nodeArgs, hook, "claude"], { env: box.env, input: payload, encoding: "utf8" });
  assert.equal(noCred.status, 0);
  assert.equal(noCred.stdout, "");
  assert.equal(noCred.stderr, "");
  assert.equal(existsSync(join(box.home, "headlights")), false, "no credential: nothing logged");
  const hookLog = join(box.home, "headlights", "hook.log");

  const mock = box.file("mock.json", { delayMs: 2500, responses: [{ moments: [
    { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved the migration.", effect: "Go on 'vai'." },
  ] }] });

  const codexRes = spawnSync(node, [...nodeArgs, hook, "codex"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(codexRes.status, 0);
  assert.equal(codexRes.stdout, "");
  assert.equal(existsSync(join(box.home, "headlights")), false, "SessionEnd ignores codex");

  const started = Date.now();
  const claudeRes = spawnSync(node, [...nodeArgs, hook, "claude"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(claudeRes.status, 0, claudeRes.stderr);
  assert.equal(claudeRes.stdout, "");
  assert.equal(claudeRes.stderr, "");
  assert.ok(Date.now() - started < 2400, "SessionEnd returned before the 2.5 s mock finished");

  const offsets = join(box.home, "headlights", "offsets.json");
  for (let i = 0; i < 60 && !existsSync(offsets); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(existsSync(offsets), "detached SessionEnd headlight finished and saved its offset");
  assert.match(readFileSync(hookLog, "utf8"), /^\[\d{4}-\d\d-\d\dT[^\]]+\] SessionEnd · claude · session abcdef12 · started$/m,
    "the log names the hook event, the session and the time");

  const gone = { ...JSON.parse(payload), transcript_path: join(box.base, "missing.jsonl") };
  spawnSync(node, [...nodeArgs, hook, "claude"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: JSON.stringify(gone), encoding: "utf8" });
  assert.match(readFileSync(hookLog, "utf8"), /\] SessionEnd · claude · session abcdef12 · skipped: transcript not found$/m,
    "a SessionEnd that cannot run still says why");
});

test("memory-install claude --preview lists SessionEnd without touching target file", (t) => {
  const box = sandbox(t);
  const previewFile = join(box.base, "claude-settings.json");
  const res = spawnSync(node, [...nodeArgs, installer, "claude", "--preview", previewFile], { env: box.env, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(existsSync(previewFile), false);
  const report = JSON.parse(res.stdout);
  assert.equal(report.client, "claude");
  assert.equal(report.applied, false);
  assert.ok(report.added.SessionEnd, "SessionEnd must be listed in claude --preview");
  assert.match(report.added.SessionEnd.hooks[0].command, /memory-hook\.mjs.+claude/);
});

test("Stop hook rolls headlight detached only when size and age thresholds are met", async (t) => {
  const box = sandbox(t);
  const sid = "abcdef12-0000-4000-8000-000000000002";
  const transcript = box.file(`${sid}.jsonl`, codexFixture());
  const mock = box.file("mock.json", { delayMs: 2500, responses: [{ moments: [
    { quote: "sim, sempre delegue revisão pro carbon", kind: "style", novelty: "new", observation: "Delegated review to carbon.", effect: "Delegate review to carbon." },
  ] }] });
  const payload = JSON.stringify({ hook_event_name: "Stop", session_id: sid, transcript_path: transcript, cwd: box.cwd });

  // Under 256 KB: Stop never spawns headlight.
  const small = spawnSync(node, [...nodeArgs, hook, "codex"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(small.status, 0, small.stderr);
  assert.equal(existsSync(join(box.home, "headlights")), false);

  // Pad transcript to >= 256 KB with no saved offset: Stop spawns detached without blocking.
  appendFileSync(transcript, "\n".repeat(STOP_MIN_BYTES));
  const started = Date.now();
  const large = spawnSync(node, [...nodeArgs, hook, "codex"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(large.status, 0, large.stderr);
  assert.ok(Date.now() - started < 2400, "Stop returned before the 2.5 s mock finished");
  assert.doesNotMatch(large.stdout, /headlight/i);

  const offsets = join(box.home, "headlights", "offsets.json");
  for (let i = 0; i < 60 && !existsSync(offsets); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(existsSync(offsets), "detached Stop headlight finished and saved its offset");
});

// Claude Code runs hooks through PowerShell on Windows; its inheritable std handles leaked into the detached headlight,
// which held the client's stdout open ~550 ms after the hook exited, and Claude Code dropped the Stop output.
test("Stop hook that rolls a headlight closes stdout right after it exits", async (t) => {
  const box = sandbox(t);
  const sid = "abcdef12-0000-4000-8000-000000000003";
  // The usage sample gives the Stop a usage line to print, so the time after the last write can be measured too.
  const usage = line({ type: "assistant", sessionId: sid, message: { id: "m-" + sid, model: "claude-test",
    usage: { input_tokens: 10, cache_read_input_tokens: 5000, output_tokens: 5 } } });
  const sessionDir = join(box.claudeHome, "projects", "C--");
  mkdirSync(sessionDir, { recursive: true });
  const transcript = join(sessionDir, `${sid}.jsonl`);
  writeFileSync(transcript, claudeFixture() + "\n".repeat(STOP_MIN_BYTES) + usage);
  const mock = box.file("mock.json", { delayMs: 3000, responses: [{ moments: [] }] });
  assert.equal(box.run(["memory", "init", "stop-timing"]).status, 0);
  const payload = JSON.stringify({ hook_event_name: "Stop", session_id: sid, transcript_path: transcript, cwd: box.cwd });
  const env = { ...box.env, PATHOS_CEREBRAS_MOCK: mock };
  const viaPowerShell = process.platform === "win32";
  const quoted = (value) => "'" + value.replace(/'/g, "''") + "'";
  const [command, args] = viaPowerShell
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "& " + [node, ...nodeArgs, hook, "claude"].map(quoted).join(" ")]]
    : [node, [...nodeArgs, hook, "claude"]];
  const timing = await new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let exitAt = 0;
    let endAt = 0;
    let lastWrite = 0;
    child.on("error", reject);
    child.stdout.on("data", () => { lastWrite = performance.now(); });
    child.stdout.on("end", () => { endAt = performance.now(); });
    child.on("exit", (code) => { exitAt = performance.now(); if (code !== 0) reject(new Error("hook exit " + code)); });
    child.on("close", () => resolve({ afterExit: Math.round(endAt - exitAt), afterWrite: lastWrite ? Math.round(endAt - lastWrite) : null }));
    child.stdin.end(payload);
  });
  t.diagnostic("stdout end after exit: " + timing.afterExit + " ms; after last write: " + timing.afterWrite + " ms" +
    (viaPowerShell ? " (PowerShell wrapper)" : ""));
  assert.match(readFileSync(join(box.home, "headlights", "hook.log"), "utf8"), /Stop · claude · session abcdef12 · started/);
  // Without the fix the pipe stays open for the whole 3 s mock (measured 2991 ms after the last write).
  assert.ok(timing.afterExit < 500, "stdout closed " + timing.afterExit + " ms after exit");
  assert.ok(timing.afterWrite !== null && timing.afterWrite < 500, "stdout closed " + timing.afterWrite + " ms after the last write");
  const offsets = join(box.home, "headlights", "offsets.json");
  for (let i = 0; i < 60 && !existsSync(offsets); i++) await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(existsSync(offsets), "the detached headlight still ran to the end");
});

test("costs.jsonl records real usage tokens for headlight and sintoniaDraft, and cost --json aggregates with historical files", (t) => {
  const box = sandbox(t);
  const hlDir = join(box.home, "headlights");
  mkdirSync(hlDir, { recursive: true });

  // Seed one legacy headlight file with usage.costUSD and verify it is never rewritten.
  const legacyFile = join(hlDir, "headlight-deadbeef-2026-12-01T10-00-00-000Z.json");
  const legacyRaw = JSON.stringify({
    session: "deadbeef-0000-4000-8000-000000000000",
    client: "codex",
    at: "2026-12-01T10:00:00.000Z",
    usage: { inputTokens: 100000, outputTokens: 2000, costUSD: 0.102 },
    moments: [],
  }, null, 2);
  writeFileSync(legacyFile, legacyRaw, "utf8");

  // Run headlight with explicit usage counts (different from estimateTokens).
  const transcript = box.file("97c51d35-070a-43fb-9e1f-ed16dfbfbe07.jsonl", claudeFixture());
  const mock = box.file("mock-usage.json", {
    usages: [{ prompt_tokens: 10000, completion_tokens: 1000 }],
    responses: [{ moments: [
      { quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migrating tables 40 and 42.", effect: "Treat 'vai' as go." },
    ] }],
  });
  const hlRes = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--trigger", "Stop", "--json"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(hlRes.status, 0, hlRes.stderr);

  // Run sintoniaDraft with explicit usage counts.
  const draftMock = box.file("draft-usage.json", {
    usages: [{ prompt_tokens: 5000, completion_tokens: 500 }],
    responses: [{ card: "Escreve rápido: \"vai\" = aprovação.\nEstado em 2026-12-07: focado.\nNão imite a gíria.", changes: ["Novo cartão."] }],
  });
  const draftRes = box.run(["memory", "sintonia", "draft", "--user", "--json"], { PATHOS_CEREBRAS_MOCK: draftMock, CLAUDECODE: "1" });
  assert.equal(draftRes.status, 0, draftRes.stderr);

  const costsFile = join(hlDir, "costs.jsonl");
  const lines = readFileSync(costsFile, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].kind, "headlight");
  assert.equal(lines[0].trigger, "Stop");
  assert.equal(lines[0].client, "claude");
  assert.equal(lines[0].session, "97c51d35-070a-43fb-9e1f-ed16dfbfbe07");
  assert.equal(lines[0].inputTokens, 10000);
  assert.equal(lines[0].outputTokens, 1000);
  assert.equal(lines[0].priceIn, 0.99);
  assert.equal(lines[0].priceOut, 1.49);
  assert.equal(lines[0].costUSD, Number(((10000 * 0.99 + 1000 * 1.49) / 1e6).toFixed(6)));

  assert.equal(lines[1].kind, "sintonia");
  assert.equal(lines[1].trigger, "manual");
  assert.equal(lines[1].client, "claude");
  assert.equal(lines[1].session, null);
  assert.equal(lines[1].inputTokens, 5000);
  assert.equal(lines[1].outputTokens, 500);
  assert.equal(lines[1].costUSD, Number(((5000 * 0.99 + 500 * 1.49) / 1e6).toFixed(6)));

  const costAll = JSON.parse(box.run(["memory", "headlight", "cost", "--json"]).stdout);
  assert.equal(costAll.calls, 3);
  assert.equal(costAll.historical.calls, 1);
  assert.equal(costAll.historical.costUSD, 0.102);
  const expectedTotal = Number((lines[0].costUSD + lines[1].costUSD + 0.102).toFixed(6));
  assert.equal(costAll.totalCostUSD, expectedTotal);
  assert.equal(costAll.avgCostUSD, Number((expectedTotal / 3).toFixed(6)));
  assert.equal(costAll.byTrigger.find((r) => r.trigger === "Stop").calls, 1);
  assert.equal(costAll.byTrigger.find((r) => r.trigger === "manual").calls, 1);
  assert.equal(costAll.byTrigger.find((r) => r.trigger === "histórico").calls, 1);
  assert.equal(costAll.byClient.find((r) => r.client === "claude").calls, 2);
  assert.equal(costAll.byClient.find((r) => r.client === "codex").calls, 1);
  assert.equal(readFileSync(legacyFile, "utf8"), legacyRaw, "legacy file is never rewritten");

  // --since excludes the older historical file.
  const costSince = JSON.parse(box.run(["memory", "headlight", "cost", "--since", "2026-12-05", "--json"]).stdout);
  assert.equal(costSince.calls, 2);
  assert.equal(costSince.historical.calls, 0);
});

test("headlight budget tracks estimated balance, sessions remaining, and warns once below US$ 5", (t) => {
  const box = sandbox(t);
  const setRes = box.run(["memory", "headlight", "budget", "--set", "5.005", "--at", "2026-12-07T00:00:00.000Z", "--json"]);
  assert.equal(setRes.status, 0, setRes.stderr);
  const setJson = JSON.parse(setRes.stdout);
  assert.equal(setJson.creditUSD, 5.005);
  assert.equal(setJson.remainingUSD, 5.005);
  assert.equal(setJson.lowBalance, false);

  const t1 = box.file("11111111-1111-4111-8111-111111111111.jsonl", claudeFixture());
  const t2 = box.file("22222222-2222-4222-8222-222222222222.jsonl", claudeFixture());
  // Each call uses 10,000 in + 1,000 out = US$0.01139. First call drops remaining from 5.005 to 4.99361 (< 5.00).
  const mock = box.file("mock-budget.json", {
    usage: { prompt_tokens: 10000, completion_tokens: 1000 },
    responses: [{ moments: [] }],
  });

  assert.equal(box.run(["memory", "headlight", "--transcript", t1, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: mock }).status, 0);
  const hookLog = join(box.home, "headlights", "hook.log");
  assert.equal(existsSync(hookLog), true);
  assert.equal((readFileSync(hookLog, "utf8").match(/budget-warning/g) ?? []).length, 1, "warns once when balance drops below $5");

  // Second call keeps balance below $5 but must NOT log a second warning.
  assert.equal(box.run(["memory", "headlight", "--transcript", t2, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: mock }).status, 0);
  assert.equal((readFileSync(hookLog, "utf8").match(/budget-warning/g) ?? []).length, 1, "does not repeat low-balance warning");

  const report = JSON.parse(box.run(["memory", "headlight", "cost", "--json"]).stdout);
  assert.equal(report.budget.source, "local-estimate");
  assert.equal(report.budget.spentSinceUSD, 0.02278);
  assert.equal(report.budget.remainingUSD, 4.98222);
  assert.equal(report.budget.avgSessionCostUSD, 0.01139);
  assert.equal(report.budget.estimatedSessionsRemaining, Math.floor(4.98222 / 0.01139));
  assert.equal(report.budget.lowBalance, true);

  const textReport = box.run(["memory", "headlight", "cost"]).stdout;
  assert.match(textReport, /estimativa local/i);
  assert.match(textReport, /session\(s\)/);
});

test("headlight sweep discovers idle Claude and Codex transcripts, skips active/processed/subagents, and respects dry-run", (t) => {
  const box = sandbox(t);
  const claudeProj = join(box.claudeHome, "projects", "C--work");
  const codexDir = join(box.codexHome, "sessions", "2026", "12", "07");
  mkdirSync(claudeProj, { recursive: true });
  mkdirSync(codexDir, { recursive: true });

  const oldTime = new Date(Date.now() - 45 * 60 * 1000);
  const freshTime = new Date(Date.now() - 5 * 60 * 1000);
  const setMtime = (path, date) => utimesSync(path, date, date);

  // 1. Orphan idle Claude session -> MUST be swept.
  const orphanClaudeId = "aaaa1111-1111-4111-8111-111111111111";
  const orphanClaude = join(claudeProj, `${orphanClaudeId}.jsonl`);
  writeFileSync(orphanClaude, claudeFixture(), "utf8");
  setMtime(orphanClaude, oldTime);

  // 2. Orphan idle Codex session -> MUST be swept.
  const orphanCodexId = "bbbb2222-2222-4222-8222-222222222222";
  const orphanCodex = join(codexDir, `rollout-2026-12-07T11-00-00-${orphanCodexId}.jsonl`);
  writeFileSync(orphanCodex, codexFixture(), "utf8");
  setMtime(orphanCodex, oldTime);

  // 3. Claude subagent transcript -> MUST be ignored.
  const subagentDir = join(claudeProj, orphanClaudeId, "subagents");
  mkdirSync(subagentDir, { recursive: true });
  const subagentFile = join(subagentDir, "agent-abcdef123456.jsonl");
  writeFileSync(subagentFile, claudeFixture(), "utf8");
  setMtime(subagentFile, oldTime);

  // 4. Recent Claude session (< 30m idle) -> MUST be skipped.
  const freshClaude = join(claudeProj, "cccc3333-3333-4333-8333-333333333333.jsonl");
  writeFileSync(freshClaude, claudeFixture(), "utf8");
  setMtime(freshClaude, freshTime);

  // 5. Active Codex session (via CODEX_THREAD_ID, even if mtime is old) -> MUST be skipped.
  const activeCodexId = "dddd4444-4444-4444-8444-444444444444";
  const activeCodex = join(codexDir, `rollout-2026-12-07T10-00-00-${activeCodexId}.jsonl`);
  writeFileSync(activeCodex, codexFixture(), "utf8");
  setMtime(activeCodex, oldTime);

  // 6. Already processed Claude session (offset == file size) -> MUST be skipped.
  const doneClaudeId = "eeee5555-5555-4555-8555-555555555555";
  const doneClaude = join(claudeProj, `${doneClaudeId}.jsonl`);
  writeFileSync(doneClaude, claudeFixture(), "utf8");
  setMtime(doneClaude, oldTime);
  mkdirSync(join(box.home, "headlights"), { recursive: true });
  writeFileSync(join(box.home, "headlights", "offsets.json"), JSON.stringify({
    [`claude:${doneClaudeId}`]: { offset: statSync(doneClaude).size, at: oldTime.toISOString() },
  }));

  // Dry-run works without credentials, never calls API, and estimates cost.
  const dryRes = box.run(["memory", "headlight", "sweep", "--dry-run", "--json"], { CODEX_THREAD_ID: activeCodexId });
  assert.equal(dryRes.status, 0, dryRes.stderr);
  const dry = JSON.parse(dryRes.stdout);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.pending, 2);
  assert.deepEqual(dry.sessions.map((s) => s.session).sort(), [orphanClaudeId, orphanCodexId]);
  assert.ok(dry.totalEstimatedInputTokens > 0 && dry.totalEstimatedCostUSD > 0);
  assert.equal(existsSync(join(box.home, "headlights", "costs.jsonl")), false, "dry-run makes no API calls");

  // --min-idle 60 skips the 45-minute-old transcripts.
  const idle60 = JSON.parse(box.run(["memory", "headlight", "sweep", "--dry-run", "--min-idle", "60", "--json"], { CODEX_THREAD_ID: activeCodexId }).stdout);
  assert.equal(idle60.pending, 0);

  // Real sweep processes both orphan sessions in series and records costs.
  const mock = box.file("sweep-mock.json", {
    responses: [
      { moments: [{ quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migration.", effect: "Treat 'vai' as go." }] },
      { moments: [{ quote: "sim, sempre delegue revisão pro carbon", kind: "style", novelty: "new", observation: "Delegated review to carbon.", effect: "Delegate review to carbon." }] },
    ],
  });
  const realRes = box.run(["memory", "headlight", "sweep", "--json"], { PATHOS_CEREBRAS_MOCK: mock, CODEX_THREAD_ID: activeCodexId });
  assert.equal(realRes.status, 0, realRes.stderr);
  const real = JSON.parse(realRes.stdout);
  assert.equal(real.status, "ok");
  assert.equal(real.pending, 2);
  assert.equal(real.succeeded, 2);
  assert.equal(real.stored, 2);

  // Subsequent sweep sees 0 pending.
  const second = JSON.parse(box.run(["memory", "headlight", "sweep", "--dry-run", "--json"], { CODEX_THREAD_ID: activeCodexId }).stdout);
  assert.equal(second.pending, 0);
});

test("sweep file lock prevents two concurrent sweeps", async (t) => {
  const box = sandbox(t);
  const claudeProj = join(box.claudeHome, "projects", "C--work");
  mkdirSync(claudeProj, { recursive: true });
  const sid = "ffff6666-6666-4666-8666-666666666666";
  const transcript = join(claudeProj, `${sid}.jsonl`);
  writeFileSync(transcript, claudeFixture(), "utf8");
  const oldTime = new Date(Date.now() - 45 * 60 * 1000);
  utimesSync(transcript, oldTime, oldTime);

  const mock = box.file("slow-mock.json", {
    delayMs: 1500,
    responses: [{ moments: [] }],
  });

  const first = new Promise((resolve, reject) => {
    execFile(node, [...nodeArgs, cli, "memory", "headlight", "sweep", "--json"], {
      env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, cwd: box.cwd, encoding: "utf8",
    }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(JSON.parse(stdout));
    });
  });

  const lockFile = join(box.home, "headlights", "sweep.lock");
  for (let i = 0; i < 40 && !existsSync(lockFile); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(lockFile), "first sweep holds sweep.lock");

  const second = JSON.parse(box.run(["memory", "headlight", "sweep", "--json"], { PATHOS_CEREBRAS_MOCK: mock }).stdout);
  assert.equal(second.status, "busy", "second sweep refuses while lock is held");

  const firstResult = await first;
  assert.equal(firstResult.status, "ok");
  assert.equal(firstResult.succeeded, 1);
  assert.equal(existsSync(lockFile), false, "lock released after sweep");
  const costLines = readFileSync(join(box.home, "headlights", "costs.jsonl"), "utf8").trim().split(/\r?\n/);
  assert.equal(costLines.length, 1, "only one sweep called the API");
});

test("SessionStart spawns sweep detached, logs pending count, skips active session, and stays silent without credential", async (t) => {
  const box = sandbox(t);
  const claudeProj = join(box.claudeHome, "projects", "C--work");
  mkdirSync(claudeProj, { recursive: true });
  const orphanId = "12121212-1212-4121-8121-121212121212";
  const orphan = join(claudeProj, `${orphanId}.jsonl`);
  writeFileSync(orphan, claudeFixture(), "utf8");
  const oldTime = new Date(Date.now() - 45 * 60 * 1000);
  utimesSync(orphan, oldTime, oldTime);

  const activeId = "34343434-3434-4343-8343-343434343434";
  const active = join(claudeProj, `${activeId}.jsonl`);
  writeFileSync(active, claudeFixture(), "utf8");
  utimesSync(active, oldTime, oldTime);

  const payload = JSON.stringify({ hook_event_name: "SessionStart", session_id: activeId, transcript_path: active, source: "startup", cwd: box.cwd });

  // Without credential: silent, creates no headlights folder.
  const noCred = spawnSync(node, [...nodeArgs, hook, "claude"], { env: box.env, input: payload, encoding: "utf8" });
  assert.equal(noCred.status, 0);
  assert.equal(existsSync(join(box.home, "headlights")), false);

  // With credential: spawns detached without waiting for delayMs, logs "SessionStart-sweep · 1 pendentes", sweeps only orphan.
  const mock = box.file("hook-sweep-mock.json", {
    delayMs: 2500,
    responses: [{ moments: [{ quote: "perfeito, vai", kind: "approval", novelty: "new", observation: "Approved migration.", effect: "Treat 'vai' as go." }] }],
  });
  // PATHOS_HEADLIGHT_SWEEP=0 skips the sweep even with a credential.
  const off = spawnSync(node, [...nodeArgs, hook, "claude"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock, PATHOS_HEADLIGHT_SWEEP: "0" }, input: payload, encoding: "utf8" });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(join(box.home, "headlights")), false);
  const started = Date.now();
  const res = spawnSync(node, [...nodeArgs, hook, "claude"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(Date.now() - started < 2400, "SessionStart returned before the 2.5 s sweep finished");

  const hookLog = join(box.home, "headlights", "hook.log");
  assert.match(readFileSync(hookLog, "utf8"), /\] SessionStart-sweep · 1 pendentes · claude · session 34343434 · started$/m);

  const costsFile = join(box.home, "headlights", "costs.jsonl");
  for (let i = 0; i < 60 && !existsSync(costsFile); i++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(existsSync(costsFile), "background SessionStart sweep finished and recorded cost");
  const lines = readFileSync(costsFile, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].trigger, "SessionStart-sweep");
  assert.equal(lines[0].session, orphanId);

  // Wait for the detached sweep to exit (summary logged, lock released) so a slow runner cannot race the next hook.
  const sweepLock = join(box.home, "headlights", "sweep.lock");
  const sweepDone = () => !existsSync(sweepLock) && /Headlight sweep \(SessionStart-sweep\)/.test(readFileSync(hookLog, "utf8"));
  for (let i = 0; i < 120 && !sweepDone(); i++) await new Promise((r) => setTimeout(r, 250));
  assert.ok(sweepDone(), "background SessionStart sweep exited and released its lock");

  // Next SessionStart with 0 pending logs "0 pendentes" and skips spawning.
  const second = spawnSync(node, [...nodeArgs, hook, "claude"], { env: { ...box.env, PATHOS_CEREBRAS_MOCK: mock }, input: payload, encoding: "utf8" });
  assert.equal(second.status, 0);
  assert.match(readFileSync(hookLog, "utf8"), /\] SessionStart-sweep · 0 pendentes · claude · session 34343434 · skipped: nothing pending$/m);
});

test("headlight streams multi-chunk slices and skips oversized lines without hitting string limits", (t) => {
  const box = sandbox(t);
  const bigToolLine = claudeUser([{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(9 * 1024 * 1024) }]);
  const transcript = box.file("78787878-7878-4787-8787-787878787878.jsonl",
    claudeAssistant("Posso prosseguir?", "2026-12-07T10:00:00.000Z") +
    bigToolLine +
    claudeUser("sim, pode seguir", { at: "2026-12-07T10:01:00.000Z" }) +
    claudeAssistant("Seguindo.", "2026-12-07T10:01:30.000Z"));
  const mock = box.file("big-mock.json", { responses: [{ moments: [
    { quote: "sim, pode seguir", kind: "approval", novelty: "new", observation: "Approved proceeding.", effect: "Proceed on confirmation." },
  ] }] });
  const res = box.run(["memory", "headlight", "--transcript", transcript, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: mock });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.estimate.turns, 1);
  assert.equal(report.moments, 1);
  assert.equal(report.end, statSync(transcript).size);
});

test("headlight scopes Claude and Codex commitments by enrolled cwd with originAt, and keeps unenrolled in _user", (t) => {
  const box = sandbox(t);
  const enrolledDir = join(box.base, "enrolled-proj");
  const unenrolledDir = join(box.base, "unenrolled-proj");
  mkdirSync(enrolledDir);
  mkdirSync(unenrolledDir);

  const runIn = (dir, command, extraEnv = {}) => {
    const res = spawnSync(node, [...nodeArgs, cli, ...command], { env: { ...box.env, ...extraEnv }, cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  runIn(enrolledDir, ["memory", "init", "alpha-proj"]);

  // 1. Synthetic Claude session in enrolled cwd (runs from unrelated box.cwd to prove transcript cwd wins).
  const claudeAgentAt = "2026-12-01T14:10:00.000Z";
  const claudeUserAt = "2026-12-01T14:15:00.000Z";
  const claudeTranscript = box.file("c1a0de01-0000-4000-8000-000000000001.jsonl", [
    line({ type: "assistant", cwd: enrolledDir, timestamp: claudeAgentAt, message: { role: "assistant", content: [{ type: "text", text: "Vou revisar os shaders." }] } }),
    line({ type: "user", cwd: enrolledDir, timestamp: claudeUserAt, message: { role: "user", content: "Eu vou gravar o demo novo." } }),
    line({ type: "assistant", cwd: enrolledDir, timestamp: "2026-12-01T14:16:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "Combinado." }] } }),
  ].join(""));
  const claudeMock = box.file("claude-scope-mock.json", {
    responses: [{
      moments: [
        { quote: "Vou revisar os shaders.", by: "agent", kind: "commitment", novelty: "new", observation: "Revisar os shaders", effect: "Acompanhar revisão." },
        { quote: "Eu vou gravar o demo novo.", by: "user", kind: "commitment", novelty: "new", observation: "Gravar o demo novo", effect: "Lembrar do demo." },
      ],
    }],
  });
  const claudeReport = runIn(box.cwd, ["memory", "headlight", "--transcript", claudeTranscript, "--client", "claude", "--json"], { PATHOS_CEREBRAS_MOCK: claudeMock });
  assert.equal(claudeReport.moments, 2);

  // 2. Synthetic Codex session in enrolled cwd: one message with timestamp, one falling back to session_meta timestamp.
  const codexStartAt = "2026-12-02T09:00:00.000Z";
  const codexMsgAt = "2026-12-02T09:20:00.000Z";
  const codexTranscript = box.file("rollout-2026-12-02T09-00-00-c0de0002-0000-4000-8000-000000000002.jsonl", [
    line({ timestamp: codexStartAt, type: "session_meta", payload: { id: "c0de0002-0000-4000-8000-000000000002", cwd: enrolledDir } }),
    line({ timestamp: codexMsgAt, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Vou trocar o nome do mapa." }] } }),
    line({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Vou medir o frametime amanhã." }] } }),
  ].join(""));
  const codexMock = box.file("codex-scope-mock.json", {
    responses: [{
      moments: [
        { quote: "Vou trocar o nome do mapa.", by: "user", kind: "commitment", novelty: "new", observation: "Trocar o nome do mapa", effect: "Atualizar mapa." },
        { quote: "Vou medir o frametime amanhã.", by: "agent", kind: "commitment", novelty: "new", observation: "Medir o frametime amanhã", effect: "Conferir medição." },
      ],
    }],
  });
  const codexReport = runIn(box.cwd, ["memory", "headlight", "--transcript", codexTranscript, "--client", "codex", "--json"], { PATHOS_CEREBRAS_MOCK: codexMock });
  assert.equal(codexReport.moments, 2);

  // 3. Synthetic Codex session in unenrolled cwd -> stays in _user with originAt.
  const unenrolledAt = "2026-12-03T18:30:00.000Z";
  const unenrolledTranscript = box.file("rollout-2026-12-03T18-30-00-00000003-0000-4000-8000-000000000003.jsonl", [
    line({ timestamp: "2026-12-03T18:00:00.000Z", type: "session_meta", payload: { id: "00000003-0000-4000-8000-000000000003", cwd: unenrolledDir } }),
    line({ timestamp: unenrolledAt, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Vou organizar a pasta solta." }] } }),
    line({ timestamp: "2026-12-03T18:31:00.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Beleza." }] } }),
  ].join(""));
  const unenrolledMock = box.file("unenrolled-mock.json", {
    responses: [{
      moments: [
        { quote: "Vou organizar a pasta solta.", by: "user", kind: "commitment", novelty: "new", observation: "Organizar a pasta solta", effect: "Confirmar organização." },
      ],
    }],
  });
  runIn(box.cwd, ["memory", "headlight", "--transcript", unenrolledTranscript, "--client", "codex", "--json"], { PATHOS_CEREBRAS_MOCK: unenrolledMock });

  const projectPromises = runIn(enrolledDir, ["memory", "promises", "--json"]);
  assert.deepEqual(
    projectPromises.map(({ title, project, originAt }) => ({ title, project, originAt })),
    [
      { title: "Revisar os shaders", project: "alpha-proj", originAt: claudeAgentAt },
      { title: "Gravar o demo novo", project: "alpha-proj", originAt: claudeUserAt },
      { title: "Medir o frametime amanhã", project: "alpha-proj", originAt: codexStartAt },
      { title: "Trocar o nome do mapa", project: "alpha-proj", originAt: codexMsgAt },
    ]
  );
  // Recording time `at` stays recent (distinct from the backdated originAt), and ageDays uses originAt.
  for (const p of projectPromises) {
    assert.ok(Date.parse(p.at) > Date.parse(p.originAt), "recording time at is preserved as capture time");
    assert.ok(p.ageDays >= 1, "ageDays is computed from originAt, not recording at");
  }

  const userPromises = runIn(box.cwd, ["memory", "promises", "--user", "--json"]);
  assert.deepEqual(
    userPromises.map(({ title, project, originAt }) => ({ title, project, originAt })),
    [{ title: "Organizar a pasta solta", project: "_user", originAt: unenrolledAt }]
  );
});

test("headlight repair --dry-run writes nothing and repair backfills project and originAt idempotently", (t) => {
  const box = sandbox(t);
  const enrolledDir = join(box.base, "beta-proj");
  const unenrolledDir = join(box.base, "loose-dir");
  mkdirSync(enrolledDir);
  mkdirSync(unenrolledDir);

  const claudeProjDir = join(box.claudeHome, "projects", "D--beta");
  const codexDir = join(box.codexHome, "sessions", "2026", "12", "03");
  mkdirSync(claudeProjDir, { recursive: true });
  mkdirSync(codexDir, { recursive: true });

  const claudeSid = "1111aaaa-1111-4111-8111-111111111111";
  const claudeOriginAt = "2026-12-03T10:15:00.000Z";
  writeFileSync(join(claudeProjDir, `${claudeSid}.jsonl`), [
    line({ type: "user", cwd: enrolledDir, timestamp: claudeOriginAt, message: { role: "user", content: "Vou ajustar o menu principal." } }),
    line({ type: "assistant", cwd: enrolledDir, timestamp: "2026-12-03T10:15:30.000Z", message: { role: "assistant", content: [{ type: "text", text: "Ok." }] } }),
  ].join(""), "utf8");

  const codexSid = "2222bbbb-2222-4222-8222-222222222222";
  const codexOriginAt = "2026-12-04T12:00:00.000Z";
  writeFileSync(join(codexDir, `rollout-2026-12-04T12-00-00-${codexSid}.jsonl`), [
    line({ timestamp: "2026-12-04T11:55:00.000Z", type: "session_meta", payload: { id: codexSid, cwd: enrolledDir } }),
    line({ timestamp: "2026-12-04T11:59:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Confere o som?" }] } }),
    line({ timestamp: codexOriginAt, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Vou calibrar o som da rail." }] } }),
  ].join(""), "utf8");

  const looseSid = "3333cccc-3333-4333-8333-333333333333";
  const looseOriginAt = "2026-12-05T08:30:00.000Z";
  writeFileSync(join(codexDir, `rollout-2026-12-05T08-30-00-${looseSid}.jsonl`), [
    line({ timestamp: "2026-12-05T08:00:00.000Z", type: "session_meta", payload: { id: looseSid, cwd: unenrolledDir } }),
    line({ timestamp: looseOriginAt, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Vou checar os backups soltos." }] } }),
    line({ timestamp: "2026-12-05T08:31:00.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Anotado." }] } }),
  ].join(""), "utf8");

  const runIn = (dir, command) => {
    const res = spawnSync(node, [...nodeArgs, cli, ...command], { env: box.env, cwd: dir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  runIn(enrolledDir, ["memory", "init", "beta-proj"]);
  // Seed one manual promise and three legacy _user headlight promises without originAt.
  runIn(box.cwd, ["memory", "promise", "Manual global task", "--user", "--id", "manual-global"]);

  const dbPath = join(box.home, "state.sqlite");
  const recordedAt = "2026-12-07T21:00:00.000Z";
  const db = new DatabaseSync(dbPath);
  const insertUserEvent = (ev) => db.prepare("INSERT INTO events VALUES ('_user', ?, ?)").run(ev.revision, JSON.stringify(ev));
  insertUserEvent({
    id: "headlight-1111aaaa-1", kind: "reference", state: "unverified", scope: "project", origin: "claude",
    title: "Headlight 2026-12-07 · 1 momento", detail: "", build: "", environment: "", evidence: { label: "", path: "" },
    parents: [], revision: "11111111-1111-4111-8111-111111111111", at: recordedAt,
  });
  insertUserEvent({
    id: "headlight-2222bbbb-1", kind: "reference", state: "unverified", scope: "project", origin: "codex",
    title: "Headlight 2026-12-07 · 1 momento", detail: "", build: "", environment: "", evidence: { label: "", path: "" },
    parents: [], revision: "22222222-2222-4222-8222-222222222222", at: recordedAt,
  });
  insertUserEvent({
    id: "headlight-3333cccc-1", kind: "reference", state: "unverified", scope: "project", origin: "codex",
    title: "Headlight 2026-12-07 · 1 momento", detail: "", build: "", environment: "", evidence: { label: "", path: "" },
    parents: [], revision: "33333333-3333-4333-8333-333333333333", at: recordedAt,
  });
  insertUserEvent({
    id: "legacy-claude", kind: "pending", state: "open", scope: "falado", origin: "claude",
    title: "Ajustar o menu principal", detail: "capturado pelo headlight headlight-1111aaaa-1", build: "", environment: "",
    evidence: { label: "", path: "" }, parents: [], by: "user", quote: "Vou ajustar o menu principal.",
    revision: "aaaa1111-1111-4111-8111-111111111111", at: recordedAt,
  });
  insertUserEvent({
    id: "legacy-codex", kind: "pending", state: "open", scope: "falado", origin: "codex",
    title: "Calibrar o som da rail", detail: "capturado pelo headlight headlight-2222bbbb-1", build: "", environment: "",
    evidence: { label: "", path: "" }, parents: [], by: "agent", quote: "Vou calibrar o som da rail.",
    revision: "bbbb2222-2222-4222-8222-222222222222", at: recordedAt,
  });
  insertUserEvent({
    id: "legacy-loose", kind: "pending", state: "open", scope: "falado", origin: "codex",
    title: "Checar os backups soltos", detail: "capturado pelo headlight headlight-3333cccc-1", build: "", environment: "",
    evidence: { label: "", path: "" }, parents: [], by: "user", quote: "Vou checar os backups soltos.",
    revision: "cccc3333-3333-4333-8333-333333333333", at: recordedAt,
  });
  db.close();

  const beforeBytes = readFileSync(dbPath);
  const dry = runIn(box.cwd, ["memory", "headlight", "repair", "--dry-run", "--json"]);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.total, 4);
  assert.equal(dry.scanned, 3);
  assert.equal(dry.skipped, 1);
  assert.equal(dry.wouldUpdate, 3);
  assert.equal(dry.updated, 0);
  assert.deepEqual(readFileSync(dbPath), beforeBytes, "repair --dry-run must not modify state.sqlite");

  const byId = Object.fromEntries(dry.items.map((item) => [item.id, item]));
  assert.equal(byId["manual-global"].status, "skipped");
  assert.equal(byId["legacy-claude"].toProject, "beta-proj");
  assert.equal(byId["legacy-claude"].toOriginAt, claudeOriginAt);
  assert.equal(byId["legacy-codex"].toProject, "beta-proj");
  assert.equal(byId["legacy-codex"].toOriginAt, codexOriginAt);
  assert.equal(byId["legacy-loose"].toProject, "_user");
  assert.equal(byId["legacy-loose"].toOriginAt, looseOriginAt);

  // Apply repair against the temporary PATHOS_MEMORY_HOME.
  const applied = runIn(box.cwd, ["memory", "headlight", "repair", "--json"]);
  assert.equal(applied.dryRun, false);
  assert.equal(applied.updated, 3);

  const betaPromises = runIn(enrolledDir, ["memory", "promises", "--json"]);
  assert.deepEqual(
    betaPromises.map(({ id, project, at, originAt }) => ({ id, project, at, originAt })),
    [
      { id: "legacy-claude", project: "beta-proj", at: recordedAt, originAt: claudeOriginAt },
      { id: "legacy-codex", project: "beta-proj", at: recordedAt, originAt: codexOriginAt },
    ]
  );

  const userPromises = runIn(box.cwd, ["memory", "promises", "--user", "--json"]);
  assert.deepEqual(
    userPromises.map(({ id, project, originAt }) => ({ id, project, originAt })),
    [
      { id: "legacy-loose", project: "_user", originAt: looseOriginAt },
      { id: "manual-global", project: "_user", originAt: undefined },
    ]
  );
  assert.equal(userPromises.find((p) => p.id === "legacy-loose").at, recordedAt, "recording timestamp at is preserved");

  // Re-running repair is a no-op.
  const second = runIn(box.cwd, ["memory", "headlight", "repair", "--dry-run", "--json"]);
  assert.equal(second.wouldUpdate, 0);
  assert.equal(second.unchanged, 3);
  assert.equal(second.skipped, 1);
});

test("cuts never leave a lone surrogate for the Cerebras JSON parser", () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(sliceSafe("ab🔄cd", 0, 3), "ab");
  assert.equal(sliceSafe("ab🔄cd", -3), "cd");
  const turn = "x".repeat(5999) + "🔄 resto";
  assert.ok(!lone.test(stripUserText(turn)));
  assert.ok(!lone.test(askedTail("🔄".repeat(400) + "a", 300)));
  assert.ok(!lone.test(askedTail("a🔄" + "b".repeat(299), 300)));
});
