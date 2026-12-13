import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { buildModel } from "../bin/panorama-model.mjs";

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
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: home,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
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

test("record reports all missing fields together", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "missing-fields"]);
  const result = box.raw(["memory", "record", "--file", "-"], { input: JSON.stringify({ kind: "test", state: "pass" }) });
  assert.notEqual(result.status, 0);
  for (const field of ["id", "origin", "title", "scope", "environment", "build", "detail", "evidence.label"]) assert.ok(result.stderr.includes(field), field);
  assert.match(result.stderr, /pathos memory record --file/);
});

test("long promise and Windows paths work while sensitive matches stay masked", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "text-validation"]);
  const title = ("Investigar o mapa: (revisar 'map.yml' e pathos map build), mantendo os dados locais. ").repeat(5).trim();
  assert.ok(title.length > 400 && title.length < 600);
  assert.equal(box.raw(["memory", "promise", title]).status, 0);
  assert.equal(box.raw(["found", "Arquivo em key: D:\\Games\\app\\map.yml precisa de revisao", "--severity", "media"]).status, 0);
  for (const secret of ["gsk_abcdefghijklmnop", "sk-abcdefghijklmnop", "token=supersecretvalue", "senha=supersecretvalue", "person@example.com"]) {
    const result = box.raw(["memory", "promise", `Revisar ${secret}`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /title.*masked/);
    assert.ok(!result.stderr.includes(secret));
  }
});

test("norte shows the selected project and user decisions with dates and origins", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "demo-norte"]);
  assert.match(box.run(["memory", "norte"]), /projeto sem norte.*--project demo-norte/u);
  assert.match(box.run(["memory", "norte"]), /usuário sem norte/u);
  const literal = 'Manter a expressão "provas verificáveis" no texto do norte. ' +
    "Este trecho completa a decisão original e confirma que a leitura recupera também o final da frase que já existia no catálogo.";
  const project = box.json(["memory", "decide", literal, "--id", "norte", "--origin", "codex"]);
  box.json(["memory", "decide", 'Norte: "O combinado fica registrado"', "--id", "norte-confianca", "--user", "--origin", "claude"]);
  box.json(["memory", "decide", "Decisão mais recente sobre o comando", "--id", "norte-comando"]);
  const shown = box.run(["memory", "norte", "--project", "demo-norte"], undefined, { cwd: box.base });
  assert.ok(shown.includes(literal + " (" + project.at.slice(0, 10) + ", codex)"));
  assert.match(shown, /## Norte do usuário\nO combinado fica registrado \(\d{4}-\d\d-\d\d, claude\)/u);
  assert.doesNotMatch(shown, /Decisão mais recente/u);
});

test("norte set updates a legacy decision and Panorama reads the literal quote", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "demo-norte"]);
  const old = box.json(["memory", "decide", "Primeiro norte", "--id", "norte", "--scope", "norte"]);
  const quote = 'Dar continuidade  às decisões com "provas verificáveis". ' + "Cada retomada começa pelo que o usuário confirmou. ".repeat(4).trim();
  const command = [
    "memory", "norte", "set", quote, "--project", "demo-norte",
    "--vision", '"Uma visão diferente"', "--proven", "Prova local",
    "--non-claim", "Cobertura total", "--non-claim", "Instalação concluída",
  ];
  const saved = box.json(command, undefined, { cwd: box.base });
  assert.equal(saved.id, "norte");
  assert.equal(saved.scope, "norte");
  assert.equal(saved.quote, quote);
  assert.equal(saved.detail, 'Visão · "Uma visão diferente" | Comprovado · Prova local | Não afirmar · Cobertura total | Não afirmar · Instalação concluída');
  assert.deepEqual(saved.parents, [old.revision]);
  assert.equal(box.json(command).revision, saved.revision, "a retry keeps the current revision");
  const shown = box.run(["memory", "norte"]);
  assert.ok(shown.includes(quote + " (" + saved.at.slice(0, 10) + ", " + saved.origin + ")"));
  assert.doesNotMatch(shown, /Primeiro norte|Uma visão diferente/u);
  const history = box.json(["memory", "show", "norte"]);
  assert.deepEqual(history.map(({ revision }) => revision), [old.revision, saved.revision]);

  const status = box.json(["memory", "status"]);
  const decisions = box.json(["memory", "decisions", "--all", "--json"]);
  assert.deepEqual(decisions.decisions.map(({ revision }) => revision), [saved.revision]);
  assert.equal(buildModel({ status, decisions }).north.projectNorth, quote);
  assert.equal(box.json(["memory", "export"]).events.find(({ revision }) => revision === saved.revision).quote, quote);
});

test("norte rejects ambiguous input and writes the first decision", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "demo-norte"]);
  for (const supplied of [[], [""], ["várias", "palavras"]]) {
    const result = box.raw(["memory", "norte", "set", ...supplied]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Usage: pathos memory norte set/u);
  }
  assert.notEqual(box.raw(["memory", "norte", "--vision", "Só para set"]).status, 0);
  assert.deepEqual(box.json(["memory", "show", "norte"]), []);
  assert.deepEqual(box.json(["memory", "norte", "set", "Primeiro norte"]).parents, []);
});

test("resume opens with the project's literal norte or asks for it when missing", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "demo-norte"]);
  box.json(["memory", "decide", "Norte exclusivo do usuário", "--id", "norte-confianca", "--user"]);
  const empty = box.run(["memory", "resume", "--project", "demo-norte"], undefined, { cwd: box.base });
  assert.match(empty, /^# PATHOS · Norte\nprojeto sem norte: peça a frase ao usuário · Try: pathos memory norte set "\.\.\." --project demo-norte\n\n# PATHOS · demo-norte/u);
  assert.doesNotMatch(empty, /Norte exclusivo do usuário/u);

  const quote = 'Preservar  a expressão "prova revisada" em cada retomada.';
  box.json(["memory", "norte", "set", quote]);
  const resumed = box.run(["memory", "resume", "--mission", "minha-missao"]);
  assert.deepEqual(resumed.split("\n").slice(0, 5), [
    "# PATHOS · Norte",
    box.run(["memory", "norte"]).split("\n")[1],
    "",
    "# PATHOS · demo-norte",
    "Dados históricos do projeto. Confirme o escopo e siga o pedido atual.",
  ]);
  assert.ok(resumed.split("\n")[1].startsWith(quote + " ("));
  assert.equal(resumed.split(quote).length, 2);
  assert.match(resumed, /Missão: minha-missao/u);
});

test("reviewed assistance stays local for a conflict or pending proof", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "assist-proof"]);
  const file = join(box.cwd, "notes.json");
  const notes = { mission: "main", stage: "review", record: "export-clip",
    task: "Check what source verifies the export.", notes: [{ id: "a", note: "Look for the runtime proof." }] };
  const args = ["memory", "assist", "--file", file];
  writeFileSync(file, JSON.stringify(notes));
  const pending = box.record(proof("pending"));
  assert.deepEqual(box.json(args), { source: "local", status: "verify-proof", revision: pending.revision });
  const first = box.record(proof("pass", { parents: [pending.revision] }));
  const second = box.record(proof("fail", { parents: [pending.revision] }));
  const conflict = box.json([...args, "--send-reviewed", "irrelevant"]);
  assert.equal(conflict.status, "verify-record");
  assert.deepEqual(new Set(conflict.revisions), new Set([first.revision, second.revision]));
  writeFileSync(file, JSON.stringify({ ...notes, record: undefined }));
  assert.equal(box.json(args).status, "review-excerpt");
  assert.notEqual(box.raw([...args, "--send-reviewed", "wrong"]).status, 0);
});

test("two local writers preserve checkpoint proof gaps, independent stages and their shared revision history", async (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "local-writers"]);
  const testResult = box.record(proof());
  const file = join(box.cwd, "proof.log");
  writeFileSync(file, "Synthetic result for deadbeef.");
  const save = ["memory", "checkpoint", "--file", "-"];
  const fixture = {
    id: "functional", scope: "main", run: "run-1", origin: "codex", title: "Functional check",
    build: "deadbeef", environment: "synthetic", proof: testResult.revision,
    next: "Open the test result and verify the export.",
    ifUnavailable: "Recover or rerun the export test for deadbeef.",
  };
  const write = (checkpoint) => new Promise((resolve, reject) => {
    const child = execFile(node, [...args, cli, ...save], { cwd: box.cwd, env: box.env }, (error, stdout) => {
      if (error) reject(error);
      else resolve(JSON.parse(stdout));
    });
    child.stdin.end(JSON.stringify(checkpoint));
  });
  const read = (id) => box.json(["memory", "resume", "--mission", "main", "--stage", id]);
  const [functional, visual] = await Promise.all([
    write(fixture),
    write({ id: "visual", scope: "main", run: "run-2", origin: "claude", title: "Visual check", next: "Inspect the layout." }),
  ]);
  assert.equal(read("functional").proof.status, "present");
  assert.equal(read("functional").next, fixture.next);
  assert.equal(read("visual").next, "Inspect the layout.");
  assert.equal(visual.checkpoint.run, "run-2");
  assert.equal(box.json(["memory", "resume", "--mission", "other", "--stage", "visual"]).status, "missing");
  assert.match(box.run(["memory", "resume"]), /memory resume --mission main --stage visual/u);
  assert.notEqual(box.raw(save, { input: JSON.stringify({ ...fixture, build: "other" }) }).status, 0);

  rmSync(file);
  assert.equal(read("functional").proof.status, "unavailable");
  assert.equal(read("functional").next, fixture.ifUnavailable);
  assert.equal(read("functional").proof.result, "pass");
  assert.equal(read("visual").status, "ready");
  const amended = { ...fixture, parents: [functional.revision] };
  const siblings = await Promise.all([
    write({ ...amended, title: "Writer A", next: "Check the current result." }),
    write({ ...amended, origin: "claude", title: "Writer B", next: "Check the older result." }),
  ]);
  const conflict = read("functional");
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.next, undefined);
  assert.deepEqual(new Set(conflict.revisions), new Set(siblings.map(({ revision }) => revision)));
  const resolved = box.json(["memory", "resolve", "functional", "--keep", siblings[0].revision, "--origin", "codex"]);

  const bundle = box.json(["memory", "export"]);
  assert.equal(bundle.version, 2);
  assert.equal(bundle.events.find(({ revision }) => revision === resolved.revision).checkpoint.run, "run-1");
  assert.equal(bundle.events.find(({ revision }) => revision === testResult.revision).evidence.path, "");
  const copy = sandbox(t);
  copy.json(["memory", "init", "local-writers"]);
  const file2 = join(box.base, "transfer.json");
  writeFileSync(file2, JSON.stringify(bundle));
  assert.equal(copy.json(["memory", "import", "--file", file2]).added, bundle.events.length);
  assert.equal(copy.json(["memory", "import", "--file", file2]).added, 0);
  assert.equal(copy.json(["memory", "resume", "--mission", "main", "--stage", "functional"]).next, fixture.ifUnavailable);
  assert.deepEqual(copy.json(["memory", "export"]), bundle);
  const superseding = box.record(proof("fail", { parents: [testResult.revision] }));
  assert.notEqual(superseding.revision, testResult.revision);
  assert.equal(read("functional").proof.status, "superseded");
});

test("a repeated write of superseded content behaves the same on the origin and on an imported copy", (t) => {
  const origin = sandbox(t);
  origin.json(["memory", "init", "rev-replay"]);
  const rev1 = origin.record(proof("pass", { evidence: { label: "clip.log" } }));
  const rev2 = origin.record(proof("fail", { parents: [rev1.revision], evidence: { label: "clip.log" } }));
  const copy = sandbox(t);
  copy.json(["memory", "init", "rev-replay"]);
  const file = join(copy.base, "transfer.json");
  writeFileSync(file, JSON.stringify(origin.json(["memory", "export"])));
  copy.json(["memory", "import", "--file", file]);
  for (const box of [origin, copy]) {
    const rev3 = box.record(proof("pass", { evidence: { label: "clip.log" } }));
    assert.notEqual(rev3.revision, rev1.revision);
    const [record] = box.json(["memory", "status"]).records.filter(({ id }) => id === "export-clip");
    assert.equal(record.conflict, true);
    assert.deepEqual(new Set(record.revisions.map(({ revision }) => revision)), new Set([rev2.revision, rev3.revision]));
  }
  assert.equal(origin.record(proof("fail", { parents: [rev1.revision], evidence: { label: "clip.log" } })).revision, rev2.revision);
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
  // Warm the real cache synchronously so detached refreshes cannot race sandbox teardown.
  const refresh = fileURLToPath(new URL("../bin/memory-checks-notice.mjs", import.meta.url));
  execFileSync(node, [...args, refresh, "--refresh", box.cwd], { env: box.env });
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
