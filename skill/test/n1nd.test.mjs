import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPool } from "../bin/pool.mjs";
import { dispatchJobs, jobsFile, n1ndNotice, policyHint } from "../bin/n1nd.mjs";

const cli = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const install = fileURLToPath(new URL("../../bin/install.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const job = (value = "Alpha", id = "one") => ({ id, request: "export const name", fields: { name: value } });
const file = "task list.jobs.json";
const marker = "@jobs:" + file;
const output = "export const Alpha;";

function sameDecision({queryId:a,...left},{queryId:b,...right}){
  assert.match(a,/^[0-9a-f]{32}$/);
  assert.match(b,/^[0-9a-f]{32}$/);
  assert.notEqual(a,b);
  assert.deepEqual(left,right);
}

test("brief advice trims ordinary direct results and retains actionable details", () => {
  const w = fixture()();
  const brief = (...args) => w.run(cli, ["n1nd", "advise", "--brief", ...args]);
  assert.equal(brief("Renderizar uma animação").stdout.trim(), "direct");
  assert.match(brief("reusar audio.py para medir a faixa").stdout, /validate and reuse/);
  for (const q of ["Copiar linhas 1 a 3 de a.md para b.md", "Não copie os arquivos", "Revise o texto"]) {
    sameDecision(JSON.parse(brief(q).stdout), w.ok("n1nd", "advise", q));
  }
  assert.match(brief("Revise", "HUD", "e", "recompilar", "com", "a", "receita", "demo").stdout, /subtasks only: validate/);
  assert.notEqual(brief("request", "--unknown").status, 0);
  assert.notEqual(brief("request", "--meter", "x").status, 0);
});

test("direct subtask suggestions count once per brief, JSON or prompt without an application", () => {
  const w = fixture()();
  const request = "Revise o projeto e copie linhas 1 a 3 de a.md para b.md";
  const stats = () => w.ok("n1nd", "stats");
  const one = { checks: 1, detected: 1, suggested: 1 };
  const brief = w.run(cli, ["n1nd", "advise", "--brief", request]);
  assert.equal(brief.status, 0, brief.stderr);
  assert.match(brief.stdout, /subtasks only/);
  assert.deepEqual(stats().advice.brief, one);
  const decision = w.ok("n1nd", "advise", request);
  assert.equal(decision.choice, "direct");
  assert.deepEqual(decision.opportunities, ["plan"]);
  assert.match(policyHint(w.cwd, w.env, request), /subtasks only/);
  const report = stats();
  assert.deepEqual(report.advice.manual, one);
  assert.deepEqual(report.advice.brief, one);
  assert.deepEqual(report.advice.prompt, one);
  assert.deepEqual(report.apply, { calls: 0, uniqueReceipts: 0 });
});

test("advise shows focused help for malformed arguments without echoing request text", () => {
  const w = fixture()();
  const request = "private-demo-195";
  const help = w.run(cli, ["n1nd", "advise", "--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /pathos n1nd advise/);
  assert.doesNotMatch(help.stdout, /pathos n1nd assemble/);
  for (const args of [[], [request, "extra"], ["--project", "wrong", request]]) {
    const r = w.run(cli, ["n1nd", "advise", ...args]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pathos n1nd advise/);
    assert.doesNotMatch(r.stdout + r.stderr, /pathos n1nd assemble|private-demo-195/);
  }
});

test("advise treats --project as a check against the registered workspace in either position", () => {
  const w = fixture()();
  const slug = "demo-195";
  const request = "Build out.js from src.js:1-2 unchanged.";
  assert.equal(w.ok("memory", "init", slug).project, slug);
  const expected = w.ok("n1nd", "advise", request);
  assert.equal(expected.choice, "plan");
  sameDecision(w.ok("n1nd", "advise", "--project", slug, request), expected);
  sameDecision(w.ok("n1nd", "advise", request, "--project", slug), expected);
  const mismatch = w.run(cli, ["n1nd", "advise", request, "--project", "other"]);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /pathos n1nd advise/);
  assert.ok(!mismatch.stderr.includes(request));
});

test("literal recommendation matches direct plan/apply without leaking bridge fields", () => {
  const w = fixture()();
  writeFileSync(join(w.cwd, "src.js"), "a\nb\nc\n");
  w.ok("n1nd", "advise", "Build out.js from src.js:1-2 unchanged.");
  const args = ["n1nd", "--root", "."];
  const plan = w.json(cli, [...args, "plan"], JSON.stringify({ out: "out.js", use: [["src.js",1,2]] }));
  const apply = () => w.json(cli, [...args, "--write", "apply"], JSON.stringify({ preview: plan.preview, key: "same" }));
  const result = apply();
  assert.ok(result.receipt && !("literalDigest" in result));
  assert.deepEqual(apply(), result);
  assert.equal(readFileSync(join(w.cwd, "out.js"), "utf8"), "a\nb\n");
  assert.deepEqual(w.ok("n1nd", "stats").literalPlans, { suggested: 1, assembledWithin30m: 1 });
});

test("unmatched literal advice needs evidence and a new suggestion clears old reasons", () => {
  const w = fixture()();
  const request = "Build out.js from src.js:1-2 unchanged.";
  const stats = () => w.ok("n1nd","stats").unmatched;
  const advise = () => w.ok("n1nd","advise",request);
  const skip = () => w.ok("n1nd","skip","format",request).recorded;
  assert.equal(skip(), false);
  advise();
  assert.equal(stats().unknown, 1);
  assert.equal(skip(), true);
  assert.equal(stats().format, 1);
  advise();
  assert.equal(stats().format, 0);
  const output = "a".repeat(100) + "\n" + "b".repeat(100);
  const observe = (id, method, verified) => w.json(cli, ["n1nd","observe"],
    JSON.stringify({ id, request, method, verified, sources: [output], output, tokens: 300 }));
  observe("unverified","direct",false);
  assert.equal(stats().unknown, 1);
  observe("script","script",true);
  assert.equal(stats().script, 1);
  advise();
  observe("direct","direct",true);
  assert.equal(stats().possibleRepeat, 1);
});

test("native meter captures boundaries and rolls back a failed close", () => {
  const w = fixture()();
  const session = w.env.CODEX_THREAD_ID = "10000000-0000-4000-8000-000000000000";
  const dir = join(w.env.CODEX_HOME, "sessions");
  mkdirSync(dir, { recursive: true });
  const emit = n => writeFileSync(join(dir, session + ".jsonl"), [
    { type: "turn_context", payload: { model: "sol" } },
    { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: {
      input_tokens: n, cached_input_tokens: 10, output_tokens: 5, total_tokens: n + 5 } } } }
  ].map(e => JSON.stringify(e)).join("\n") + "\n");
  const request = "Build out.js from src.js:1-2 unchanged.";
  const body = JSON.stringify({ request, id: "native", method: "plan", verified: true, output, meter: true });
  emit(100);
  assert.equal(w.ok("n1nd", "advise", request, "--meter", "native").meterStarted, true);
  const args = ["n1nd", "observe"];
  assert.notEqual(w.run(cli, args, body).status, 0);
  emit(175);
  assert.equal(w.json(cli, args, body).event.tokens, 75);
  assert.notEqual(w.run(cli, args, body).status, 0);
  assert.equal(w.ok("n1nd", "stats").observedCosts.observations, 1);
});

test("Hermes uses only dedicated session counters including cache, without message access", async () => {
  const w = fixture()();
  w.env.HERMES_HOME = w.cwd;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(w.cwd, "state.db"));
  try {
    db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY, model TEXT, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens); INSERT INTO sessions VALUES('demo_1','sol',1,2,3,4)");
    const request = "Extract file spans";
    const open = ["n1nd", "advise", request, "--meter", "sample", "hermes"];
    assert.notEqual(w.run(cli, [...open, "absent"]).status, 0);
    assert.equal(w.ok(...open, "demo_1").meterStarted, true);
    db.exec("UPDATE sessions SET input_tokens=2, output_tokens=4, cache_read_tokens=6, cache_write_tokens=8");
    const body = JSON.stringify({ request, id: "sample", method: "direct", verified: false, output,
      meter: true, client: "hermes", session: "demo_1" });
    assert.equal(w.json(cli, ["n1nd", "observe"], body).event.tokens, 10);
    assert.equal(w.ok("n1nd", "stats").observedCosts.groups[0].tokensPerVerified, null);
  } finally { db.close(); }
});

test("generic plan skips stay separate from exact assembly receipts", () => {
  const w = fixture()();
  const request = "Copiar linhas dos arquivos de origem";
  assert.equal(w.ok("n1nd", "advise", request).choice, "plan");
  const skip = text => w.ok("n1nd", "skip", "scope", text);
  assert.match(skip(request + "X").reason, /No pending/);
  assert.equal(skip(request).recorded, true);
  assert.equal(skip(request).recorded, true);
  const stats = w.ok("n1nd", "stats");
  assert.equal(stats.genericSkips.scope, 1);
  assert.equal(stats.literalPlans.suggested, 0);
  w.ok("n1nd", "advise", request);
  assert.equal(w.ok("n1nd", "stats").genericSkips.scope, 0);
});

test("Hermes prompt only uses the current request and process directory", () => {
  const w = fixture()();
  const script = fileURLToPath(new URL("../bin/n1nd-hermes.mjs", import.meta.url));
  const request = "Build out.js from src.js:1-2 unchanged.";
  const run = (user_message, cwd = w.cwd) => w.json(script, [], JSON.stringify({
    hook_event_name: "pre_llm_call", cwd, extra: { user_message, conversation_history: [request, "PRIVATE"] }
  }));
  assert.deepEqual(run("Write an original poem"), {});
  assert.deepEqual(run(request, tmpdir()), {});
  const { context } = run(request);
  assert.match(context, /out.js/);
  assert.doesNotMatch(context, /PRIVATE/);
  assert.deepEqual(w.ok("n1nd", "stats").clients.find(c => c.client === "hermes")?.suggestions, 1);
});

function fixture(client) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pathos n1nd ")));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "claude"), PATHOS_MEMORY_HOME: join(home, "memory"),
    PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0", PATHOS_AGY_SCRIPT: join(home, "fake.py") };
  if(client)env.PATHOS_N1ND_CLIENT=client;
  writeFileSync(env.PATHOS_AGY_SCRIPT, "import json,sys\nprint(json.dumps(dict(argv=sys.argv[1:])))\n");
  return function workspace(name = "work") {
    const cwd = join(home, name);
    mkdirSync(cwd);
    function run(script, args, input = "") {
      return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args],
        { env, cwd, input, windowsHide: true, encoding: "utf8", timeout: 20000 });
    }
    function json(script, args, input) {
      const r = run(script, args, input);
      assert.equal(r.status, 0, String(r.error || r.stderr || r.stdout));
      return JSON.parse(r.stdout);
    }
    const ok = (...args) => json(cli, args);
    const write = (path, data) => writeFileSync(join(cwd, path), JSON.stringify(data));
    const batch = (...jobs) => write(file, { schema: "pathos-jobs-v1", jobs });
    const route = () => ok("agent", "route", file);
    const proof = (answers, hash = route().batch) => write("proof.json", { batch: hash, answers });
    const learn = (answers = { one: output }) => {
      proof(answers);
      return ok("n1nd", "accept", file, "proof.json");
    };
    batch(job());
    return { cwd, env, run, json, ok, batch, route, proof, learn };
  };
}

test("N1ND feedback returns the same open ticket and rejects sensitive details", () => {
  const { ok, run } = fixture()();
  const args = ["n1nd", "report", "hermes", "demo", "assemble"];
  const first = ok(...args, "wrong line");
  assert.equal(first.project, "pathos-next-prompt");
  assert.ok(first.id);
  assert.deepEqual(ok(...args, "wrong line"), { ...first, existing: true });
  for (const agent of ["codex", "claude"]) {
    const other = ok("n1nd", "report", agent, "demo", "assemble", "wrong line");
    assert.equal(other.existing, false);
    assert.notEqual(other.id, first.id);
    assert.equal(ok("n1nd", "report", agent, "demo", "assemble", "wrong line").id, other.id);
  }
  for (const detail of ["token=example", "erro C:\\Users\\private", "path=D:/private", "\\\\server\\share", "em /home/private", "(/tmp/a)"]) {
    const rejected = run(cli, [...args, detail]);
    assert.notEqual(rejected.status, 0);
    assert.ok(!rejected.stderr.includes(detail));
  }
  assert.equal(ok(...args, "1/3 linhas copiadas").existing, false);
});

test("inspect offers a private verified preview only for the inspected source before writing", async () => {
  const { createHash } = await import("node:crypto");
  const w = fixture()();
  const request = "Copie a função soma para novo.py";
  const body = "def soma(a, b):\n    return a + b  # privateBody\n";
  writeFileSync(join(w.cwd, "src.py"), "# privateHeader\n" + body);
  writeFileSync(join(w.cwd, "other.py"), "# unrelatedSource\n");
  const miss = w.ok("n1nd", "inspect", "other.py", request);
  assert.ok(!miss.proposal);
  writeFileSync(join(w.cwd, "duplicate.py"), "def soma(): return 0\n");
  assert.match(policyHint(w.cwd, w.env, "Leia src.py e copie a função soma para novo.py"), /"preview"/);
  assert.doesNotMatch(policyHint(w.cwd, w.env, "Leia other.py e copie a função soma para novo.py"), /"preview"/);
  const hit = w.ok("n1nd", "inspect", "src.py", request);
  assert.match(hit.proposal.preview, /\S/);
  assert.equal(hit.validation.sha256, createHash("sha256").update(body).digest("hex"));
  assert.doesNotMatch(JSON.stringify([hit, miss]), /privateBody|privateHeader|unrelatedSource|return a \+ b/);
  assert.throws(() => readFileSync(join(w.cwd, "novo.py")), { code: "ENOENT" });
});

test("local hash advice recommends compare and reports ordered digests for equal and different files", async () => {
  const { createHash } = await import("node:crypto");
  const w = fixture()();
  const hash = value => createHash("sha256").update(value).digest("hex");
  assert.match(policyHint(w.cwd, w.env, "Comparar hashes de arquivos locais"), /n1nd compare/);
  writeFileSync(join(w.cwd, "a.txt"), "abc");
  for (const second of ["abc", "abd"]) {
    writeFileSync(join(w.cwd, "b.txt"), second);
    const result = w.ok("n1nd", "compare", "a.txt", "b.txt");
    assert.equal(result.equal, second === "abc");
    assert.deepEqual(result.sha256, [hash("abc"), hash(second)]);
  }
});

test("free advice prepares only the local assembly part across subfolders", () => {
  const w = fixture()();
  for (const dir of ["lib", "src"]) mkdirSync(join(w.cwd, dir), { recursive: true });
  writeFileSync(join(w.cwd, "lib/a.py"), "def soma(a, b): return a + b\n");
  writeFileSync(join(w.cwd, "src/b.py"), "# header\ndef dobro(x): return x * 2\n");
  const request = "Crie pacote.py com soma e dobro. Depois escreva testes.";
  const advice = w.ok("n1nd", "advise", request);
  assert.ok(advice.proposal?.preview);
  assert.deepEqual(advice.plan, { out: "pacote.py", use: [["lib/a.py", 1, 1], ["src/b.py", 2, 2]] });
  const hint = policyHint(w.cwd, w.env, request);
  assert.match(hint, /parcial|partial/i);
  assert.match(hint, /"preview"/);
  assert.throws(() => readFileSync(join(w.cwd, "pacote.py")), { code: "ENOENT" });
});

test("free advice refuses conditional assembly and ambiguous names in subfolders", () => {
  const w = fixture()();
  for (const dir of ["lib", "src"]) mkdirSync(join(w.cwd, dir), { recursive: true });
  writeFileSync(join(w.cwd, "lib/a.py"), "def soma(a, b): return a + b\n");
  const refuse = request => {
    assert.ok(!w.ok("n1nd", "advise", request).proposal);
    assert.doesNotMatch(policyHint(w.cwd, w.env, request), /"preview"/);
  };
  refuse("Se os testes passarem, crie pacote.py com soma. Depois escreva testes.");
  writeFileSync(join(w.cwd, "src/b.py"), "def soma(a, b): return b + a\n");
  refuse("Crie pacote.py com soma. Depois escreva testes.");
  assert.throws(() => readFileSync(join(w.cwd, "pacote.py")), { code: "ENOENT" });
});

test("free advice and prompt discover a private function and link one application", () => {
  const w = fixture()();
  w.env.PATHOS_N1ND_ORIGIN = 'work'; // Isolated temporary home exercises the work-only aggregate.
  const request = "Copie a função calcular para saida.py";
  const selected = "def calcular():\n    return 'privateValue'\n";
  writeFileSync(join(w.cwd, "src.py"), "# privateHeader\n" + selected + "# privateTail\n");
  const advice = w.ok("n1nd", "advise", request);
  const hint = policyHint(w.cwd, w.env, request);
  assert.doesNotMatch(JSON.stringify(advice) + hint, /privateHeader|privateValue|privateTail/);
  assert.match(hint, /"preview"/);
  const { preview, key } = advice.proposal;
  assert.match(preview, /\S/);
  assert.match(key, /\S/);
  const dest = join(w.cwd, "saida.py");
  assert.throws(() => readFileSync(dest), { code: "ENOENT" });
  const result = w.json(cli, ["n1nd", "--root", ".", "--write", "apply"], JSON.stringify({ preview, key }));
  assert.ok(result.receipt);
  assert.equal(readFileSync(dest, "utf8"), selected);
  assert.equal(w.ok("n1nd", "stats", "--all").readyMatched, 1);
});

test("free advice refuses ambiguous function names across files", () => {
  const w = fixture()();
  const request = "Copie a função calcular para saida.py";
  writeFileSync(join(w.cwd, "src.py"), "def calcular(): return 1\n");
  writeFileSync(join(w.cwd, "other.py"), "def calcular(): return 2\n");
  assert.ok(!w.ok("n1nd", "advise", request).proposal);
  assert.doesNotMatch(policyHint(w.cwd, w.env, request), /"preview"/);
  assert.throws(() => readFileSync(join(w.cwd, "saida.py")), { code: "ENOENT" });
  assert.equal(w.ok("n1nd", "stats", "--all").ready, 0);
});

test("literal advice prepares a private, ready proposal and refuses changed sources", () => {
  const workspace = fixture();
  for (const changed of [false, true]) {
    const w = workspace(changed ? "stale" : "fresh");
    const src = join(w.cwd, "src.js"), dest = join(w.cwd, "helper.js");
    const first = "const privateSource = 23;\n";
    writeFileSync(src, first + "privateTail();\n");
    const advice = w.ok("n1nd", "advise", "Build helper.js from src.js:1-1 unchanged.");
    assert.doesNotMatch(JSON.stringify(advice), /privateSource|privateTail/);
    const { preview, key } = advice.proposal;
    assert.match(preview, /\S/);
    assert.match(key, /\S/);
    assert.throws(() => readFileSync(dest), { code: "ENOENT" });
    const args = ["n1nd", "--root", ".", "--write", "apply"];
    const input = JSON.stringify({ preview, key });
    if (changed) {
      writeFileSync(src, "const privateSource = 24;\nprivateTail();\n");
      const refused = w.run(cli, args, input);
      assert.ifError(refused.error);
      assert.notEqual(refused.status, 0);
      assert.throws(() => readFileSync(dest), { code: "ENOENT" });
    } else {
      assert.ok(w.json(cli, args, input).receipt);
      assert.equal(readFileSync(dest, "utf8"), first);
    }
  }
});

test("both clients receive exact spans before generation without writing the destination", () => {
  const w = fixture()();
  writeFileSync(join(w.cwd, "src.js"), "const secretSource = 23;\n");
  const event = JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: w.cwd,
    prompt: "Build helper.js from src.js:1-1 unchanged." });
  for (const host of ["codex", "claude"]) {
    const text = w.json(hook, [host], event).hookSpecificOutput.additionalContext;
    assert.ok(text.includes(JSON.stringify({ out: "helper.js", use: [["src.js", 1, 1]] })));
    assert.doesNotMatch(text, /secretSource/);
  }
  writeFileSync(join(w.cwd, "helper.js"), "existing", { flag: "wx" });
  const r = w.run(hook, ["codex"], event);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /n1nd/);
});

test("project stats record learning and deduplicate CLI retries, with opt-out", () => {
  const work = fixture(), w = work(), other = work("other");
  const stats = () => w.ok("n1nd", "stats");
  w.learn();
  w.route();
  assert.deepEqual(stats().route, { calls: 2, uniqueBatches: 1, localProposals: 1, pending: 1 });
  assert.equal(stats().accept.learned, 1);
  const fileOp = (op, data) => w.json(cli, ["n1nd", "--root", ".", "--write", op], JSON.stringify(data));
  const { preview } = fileOp("plan", { out: "new.md", use: ["hello"] });
  const { receipt } = fileOp("apply", { preview, key: "first" });
  fileOp("apply", { preview, key: "first" });
  fileOp("undo", { receipt, key: "back" });
  assert.equal(w.run(cli, ["n1nd", "--root=.", "apply"], "{}").status, 2);
  const report = stats();
  assert.deepEqual(report.apply, { calls: 2, uniqueReceipts: 1 });
  assert.equal(report.undo.uniqueReceipts, 1);
  assert.equal(report.errors.apply, 1);
  assert.equal(other.ok("n1nd", "stats").route.calls, 0);
  w.env.PATHOS_N1ND_METRICS = "0";
  w.route();
  assert.deepEqual(stats(), report);
});

test("cold, accepted, hot and retired through separate CLI invocations", () => {
  const w = fixture()();
  const before = w.route();
  assert.equal(before.pending[0].reason, "unseen");
  assert.equal(n1ndNotice(w.cwd, w.env), "");
  const result = w.learn().learned.one;
  assert.ok(result.created);
  assert.equal(w.learn().learned.one.created, false);
  w.batch(job("Beta"));
  const hot = w.route();
  assert.notEqual(hot.batch, before.batch);
  assert.equal(hot.prompt, null);
  assert.equal(hot.local[0].text, "export const Beta;");
  assert.match(n1ndNotice(w.cwd, w.env), /agent route/);
  const context = w.json(hook, ["codex"], JSON.stringify({ hook_event_name: "SessionStart", cwd: w.cwd }));
  assert.match(JSON.stringify(context), /N1ND/);
  assert.equal(w.ok("n1nd", "retire", result.operation).revoked, result.operation);
  assert.equal(w.route().pending[0].reason, "unseen");
});

test("accepted operations are shared only by workspaces attached to the same PATHOS project", () => {
  const workspace = fixture();
  const a = workspace("editor"), b = workspace("review"), c = workspace("other");
  a.ok("memory", "init", "shared");
  b.ok("memory", "init", "shared", "--attach");
  c.ok("memory", "init", "isolated");
  a.learn();
  b.batch(job("Bravo"));
  assert.equal(b.route().local[0].text, "export const Bravo;");
  assert.equal(c.route().local.length, 0);
  assert.equal(workspace("outside").route().local.length, 0);
});

test("conflicts and case guards fall back, duplicate IDs and stale acceptance fail closed", () => {
  const w = fixture()();
  w.proof({ one: output });
  w.batch(job("alpha"));
  assert.notEqual(w.run(cli, ["n1nd", "accept", file, "proof.json"]).status, 0);
  assert.equal(w.route().local.length, 0);
  assert.deepEqual(w.learn({ one: "alpha" }).skipped, ["one"]);
  w.learn({ one: "export const alpha;" });
  w.batch(job("Gamma"));
  assert.equal(w.route().pending[0].reason, "guard");
  w.batch(job("alpha"));
  const conflict = w.learn({ one: "export const alpha!" }).learned.one;
  assert.ok(conflict.conflict);
  assert.equal(w.route().pending[0].reason, "conflict");
  w.ok("n1nd", "retire", conflict.operation);
  assert.equal(w.route().local[0].text, "export const alpha;");
  w.batch(job(), job());
  assert.notEqual(w.run(cli, ["agent", "route", file]).status, 0);
  writeFileSync(join(w.cwd, file), '{"schema":"pathos-jobs-v1","jobs":[],"jobs":[]}');
  assert.notEqual(w.run(cli, ["agent", "route", file]).status, 0);
});

test("a hot plan needs no provider and dispatch bypasses both pool clients and agy", () => {
  const w = fixture()();
  w.learn();
  const plan = w.ok("mission", "plan", file, "--json");
  assert.deepEqual(plan.routing, { local: 1, pending: 0 });
  assert.deepEqual(plan.options, []);
  for (const args of [
    ["agent", "new", "--yes", "--here", "--model", "offline"],
    ["pool", "run", "codex", "--", "exec", "-m", "offline"],
    ["pool", "run", "claude", "--", "-p", "--model", "offline"],
  ]) {
    const receipt = w.ok(...args, marker);
    assert.equal(receipt.local[0].text, output);
    assert.deepEqual(receipt.pending, []);
  }
});

test("mixed dispatch forwards only pending data and preserves the platform gate", async () => {
  const w = fixture()();
  w.learn();
  w.batch(job("PrivateValue"), { ...job("Unknown", "two"), request: "let name" });
  const r = w.route();
  assert.equal(r.pending.length, 1);
  assert.doesNotMatch(r.prompt, /PrivateValue/);
  const capture = { log: "", write(text) { this.log += text; } };
  assert.equal(dispatchJobs(file, w.cwd, w.env, capture, capture), r.prompt);
  assert.doesNotMatch(capture.log, /PrivateValue/);
  assert.match(capture.log, /"pending":\["two"\]/);
  const mixed = w.ok("agent", "new", "--yes", "--here", "--model", "offline", "--json", marker);
  assert.equal(mixed.argv.at(-1), r.prompt);
  await assert.rejects(runPool("codex", ["exec", "-m", "offline", marker],
    { cwd: w.cwd, env: w.env, platform: "win32", stderr: capture }), /Windows/);
});

test("never drop extra instructions or required reports", () => {
  const w = fixture()();
  w.learn();
  assert.equal(jobsFile("a plain prompt"), null);
  for (const args of [
    ["agent", "new", "--yes", "--here", "--model", "offline", "extra", marker],
    ["agent", "new", "--yes", "--here", "--model", "offline", marker, "extra"],
    ["agent", "new", "--yes", "--here", "--model", "offline", "--mission", "other", marker],
    ["pool", "run", "codex", "--", "exec", "-m", "offline", "-o", "file", marker],
    ["pool", "run", "codex", "--", "exec", "extra", marker],
    ["pool", "run", "codex", "--", "exec", "-m", "offline", "@jobs:wrong"],
  ]) assert.notEqual(w.run(cli, args).status, 0, args.join(" "));
});

test("both offline installers ship the Python engine and the installed CLI can plan and apply", () => {
  for (const client of ["codex", "claude"]) {
    const w = fixture()();
    const config = w.json(install, [client, "--json", "--apply", "--hooks"]);
    const prompt = { hook_event_name: "UserPromptSubmit", cwd: w.cwd, prompt: "Copy lines from files" };
    const advice = w.json(join(config.target, "bin", "memory-hook.mjs"), [client], JSON.stringify(prompt));
    assert.match(advice.hookSpecificOutput.additionalContext, /n1nd/);
    const pathos = join(config.target, "bin", "pathos.mjs");
    assert.equal(w.json(pathos, ["agent", "route", file]).pending[0].id, "one");
    writeFileSync(join(w.cwd, "src.txt"), "old\n");
    const plan = w.json(pathos, ["n1nd", "--root", ".", "plan"], JSON.stringify({ out: "new.txt", use: [["src.txt"], "new\n"] }));
    const receipt = w.json(pathos, ["n1nd", "--root", ".", "--write", "apply"], JSON.stringify({ preview: plan.preview, key: "abc" }));
    assert.ok(receipt.receipt);
    assert.equal(readFileSync(join(w.cwd, "new.txt"), "utf8"), "old\nnew\n");
  }
});

test("stitch uses accepted project operations, refuses a revoked preview and never invents a fill", () => {
  const workspace = fixture();
  const teacher = workspace("teacher"), builder = workspace("builder");
  teacher.ok("memory", "init", "example");
  builder.ok("memory", "init", "example", "--attach");
  const token = teacher.learn().learned.one.operation;
  const { id, ...input } = job("Delta");
  writeFileSync(join(builder.cwd, "value.json"), JSON.stringify(input));
  writeFileSync(join(builder.cwd, "source.md"), "## Intro\nStart\n");
  const args = ["n1nd", "--root", ".", "stitch"];
  const spec = JSON.stringify({ out: "first.md", use: [["source.md", "Intro"], { slot: "line" }, "\n"],
    auto: { line: "value.json" } });
  const preview = builder.json(cli, args, spec);
  assert.equal(preview.automatic.line, token);
  assert.equal(preview.new, "Start\nexport const Delta;\n");
  const apply = ["n1nd", "--root", ".", "--write", "apply"];
  const receipt = builder.json(cli, apply, JSON.stringify({ preview: preview.preview, key: "first" }));
  assert.equal(readFileSync(join(builder.cwd, "first.md"), "utf8"), preview.new);
  const again = JSON.stringify({ out: "second.md", again: receipt.receipt, auto: { line: "value.json" } });
  const second = builder.json(cli, args, again);
  assert.equal(second.new, preview.new);
  teacher.ok("n1nd", "retire", token);
  const refused = builder.run(cli, apply, JSON.stringify({ preview: second.preview, key: "second" }));
  assert.notEqual(refused.status, 0);
  assert.equal(builder.json(cli, args, spec).status, "review");
  assert.throws(() => readFileSync(join(builder.cwd, "second.md")), { code: "ENOENT" });
});

const automaticJob = (request, id = "one") => ({ id, request });

test("automatic requests learn cold, resolve changed numbers and short references, and retire", () => {
  const workspace = fixture();
  const w = workspace("auto"), other = workspace("isolated-auto");
  w.batch(automaticJob("Atualize ticket 410"));
  assert.equal(w.route().pending[0].reason, "unseen");
  const learned = w.learn({ one: "ticket 410" }).learned.one;
  assert.match(learned.ref, /^t[0-9a-f]{12}$/);
  w.batch(automaticJob("Atualize ticket 411"));
  assert.equal(w.route().local[0].text, "ticket 411");
  w.batch({ id: "one", ref: learned.ref, args: ["412"] });
  assert.equal(w.route().local[0].text, "ticket 412");
  other.batch(automaticJob("Atualize ticket 411"));
  assert.equal(other.route().pending[0].reason, "unseen");
  w.ok("n1nd", "retire", learned.operation);
  w.batch(automaticJob("Atualize ticket 411"));
  assert.equal(w.route().pending[0].reason, "unseen");
});

test("automatic ambiguity and semantic changes remain pending or are not learned", () => {
  const w = fixture()();
  w.batch(automaticJob("Atualize ticket 410"));
  assert.deepEqual(w.learn({ one: "ticket 410 inventado" }).skipped, ["one"]);
  w.learn({ one: "ticket 410" });
  for (const request of ["Atualize ticket 410 e 410", "Atualize ticket 0411", "Atualize ticket -411", "Atualize outro ticket 411"]) {
    w.batch(automaticJob(request));
    assert.equal(w.route().local.length, 0, request);
  }
  w.batch(automaticJob("Exporte `Alpha`"));
  w.learn({ one: "Exporte Alpha" });
  w.batch(automaticJob("Exporte `alpha`"));
  assert.equal(w.route().pending[0].reason, "guard");
  w.batch(automaticJob("Exporte `Exporte`"));
  assert.equal(w.route().pending[0].reason, "guard");
});

test("automatic conflicting recipes block implicit and explicit reuse", () => {
  const w = fixture()();
  w.batch(automaticJob("Atualize ticket 410", "first"), automaticJob("Atualize ticket 411", "second"));
  const result = w.learn({ first: "ticket 410", second: "Atualize ticket 411" });
  assert.ok(result.learned.second.conflict);
  w.batch(automaticJob("Atualize ticket 412"));
  assert.equal(w.route().pending[0].reason, "conflict");
  w.batch({ id: "one", ref: result.learned.first.ref, args: ["412"] });
  assert.notEqual(w.run(cli, ["agent", "route", file]).status, 0);
});

test("automatic mixed batches omit local data and duplicate answers cannot write", () => {
  const w = fixture()();
  w.batch(automaticJob("Exporte `PrivateValue`"));
  w.learn({ one: "Exporte PrivateValue" });
  w.batch(automaticJob("Exporte `SecretValue`", "local"), automaticJob("Atualize ticket 410", "pending"));
  const route = w.route();
  assert.equal(route.local[0].text, "Exporte SecretValue");
  assert.doesNotMatch(route.prompt, /SecretValue/);
  writeFileSync(join(w.cwd, "proof.json"), `{"batch":"${route.batch}","answers":{"pending":"ticket 410","pending":"ticket 410"}}`);
  assert.notEqual(w.run(cli, ["n1nd", "accept", file, "proof.json"]).status, 0);
  assert.equal(w.route().pending[0].reason, "unseen");
  w.proof({ pending: "ticket 410", local: "Exporte SecretValue" }, route.batch);
  assert.notEqual(w.run(cli, ["n1nd", "accept", file, "proof.json"]).status, 0);
  assert.equal(w.route().pending[0].reason, "unseen");
});

test("project feedback suppresses hints when verified scripts cost less, even with more tokens", () => {
  const workspace = fixture("claude"), w = workspace();
  const request = "Copy lines from two files";
  const hint = x => x.run(hook, ["claude"], JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: x.cwd, prompt: request })).stdout;
  assert.match(hint(w), /n1nd/);
  for (const [method, tokens, costNanoUsd] of [["plan", 50, 300], ["script", 60, 250]]) {
    const input = JSON.stringify({ id: method, request, method, tokens, costNanoUsd, output: "ok", verified: true });
    assert.equal(w.json(cli, ["n1nd", "observe"], input).missed, false);
    assert.notEqual(w.run(cli, ["n1nd", "observe"], input).status, 0);
  }
  const advice = w.ok("n1nd", "advise", request);
  assert.equal(advice.choice, "direct");
  assert.equal(advice.samples, 2);
  assert.match(advice.reason, /USD/);
  assert.doesNotMatch(hint(w), /n1nd/);
  assert.match(hint(workspace("separate")), /n1nd/);
});

function assemblyFixture(...jobs) {
  const w = fixture()();
  const source = "const café = '☕';\r\nexport { café };\r\n";
  writeFileSync(join(w.cwd, "src.js"), source + "// not selected\r\n");
  writeFileSync(join(w.cwd, "demo.jobs.json"), JSON.stringify({ schema: "pathos-assemble-v1", jobs }));
  const assemble = () => w.ok("n1nd", "assemble", "--write", "demo.jobs.json");
  return { ...w, source, assemble };
}

test("nested literal outputs require an existing directory and a fresh file", () => {
  const w = assemblyFixture({ id: "nested", request: "Build reports/out.js from src.js:1-2 unchanged." });
  assert.equal(w.assemble().pending.length, 1);
  mkdirSync(join(w.cwd, "reports"));
  assert.equal(w.assemble().completed[0].out, "reports/out.js");
  const target = join(w.cwd, "reports/out.js");
  assert.equal(readFileSync(target, "utf8"), w.source);
  writeFileSync(target, "owner");
  assert.equal(w.assemble().pending.length, 1);
  assert.equal(readFileSync(target, "utf8"), "owner");
});

const exactAssembly = { id: "local", request: "Crie out.js com src.js:1-2 sem alterações." };

test("assemble verifies the exact UTF-8 and CRLF bytes and returns a local receipt", async () => {
  const { createHash } = await import("node:crypto");
  const w = assemblyFixture(exactAssembly);
  const { completed, pending, prompt } = w.assemble();
  assert.deepEqual(pending, []);
  assert.equal(prompt, null);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].id, "local");
  assert.equal(completed[0].out, "out.js");
  assert.match(completed[0].receipt, /\S/);
  assert.equal(completed[0].sha, createHash("sha256").update(w.source).digest("hex"));
  assert.deepEqual(readFileSync(join(w.cwd, "out.js")), Buffer.from(w.source));
});

test("assemble delegates only exceptions and never includes completed work in the prompt", () => {
  const exception = { id: "logic", request: "Implement a stable sort in sort.js" };
  const w = assemblyFixture(exactAssembly, exception);
  const { completed, pending, prompt } = w.assemble();
  assert.deepEqual(completed.map(x => x.id), ["local"]);
  assert.deepEqual(pending.map(({ id, request }) => ({ id, request })), [exception]);
  assert.match(pending[0].reason, /\S/);
  assert.ok(prompt.includes(exception.request));
  assert.doesNotMatch(prompt, /out\.js|src\.js|café|☕/);
  assert.ok(!prompt.includes(completed[0].receipt));
  assert.ok(!prompt.includes(completed[0].sha));
});

test("assemble preserves existing files and leaves missing sources unresolved", () => {
  const w = assemblyFixture(exactAssembly, { id: "missing", request: "Build draft.js from absent.js:1-2 unchanged." });
  writeFileSync(join(w.cwd, "out.js"), "owner data");
  const { completed, pending } = w.assemble();
  assert.deepEqual(completed, []);
  assert.deepEqual(pending.map(x => x.id).sort(), ["local", "missing"]);
  for (const row of pending) assert.match(row.reason, /\S/);
  assert.equal(readFileSync(join(w.cwd, "out.js"), "utf8"), "owner data");
  assert.throws(() => readFileSync(join(w.cwd, "draft.js")), { code: "ENOENT" });
});

test("assemble requires write authorization and validates all IDs before publication", () => {
  for (const duplicate of [false, true]) {
    const w = duplicate
      ? assemblyFixture(exactAssembly, { id: "local", request: "Build second.js from src.js:1-1 unchanged." })
      : assemblyFixture(exactAssembly);
    const r = w.run(cli, ["n1nd", "assemble", ...(duplicate ? ["--write"] : []), "demo.jobs.json"]);
    assert.notEqual(r.status, 0);
    for (const path of ["out.js", "second.js"])
      assert.throws(() => readFileSync(join(w.cwd, path)), { code: "ENOENT" });
  }
});

test("assemble rejects duplicate and dependent outputs before the first publication", () => {
  for (const request of ["Create OUT.js from src.js:1-1", "Build next.js from out.js:1-1"]) {
    const w = assemblyFixture(exactAssembly, { id: "second", request });
    assert.notEqual(w.run(cli, ["n1nd", "assemble", "--write", "demo.jobs.json"]).status, 0);
    assert.throws(() => readFileSync(join(w.cwd, "out.js")), { code: "ENOENT" });
  }
});

test("read-only pool cannot authorize assembly writes", () => {
  const w = assemblyFixture(exactAssembly);
  const r = w.run(cli, ["pool", "run", "codex", "--leitura", "--", "exec", "-m", "offline", "@assemble:demo.jobs.json"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /writable workspace/);
  assert.throws(() => readFileSync(join(w.cwd, "out.js")), { code: "ENOENT" });
});

test("free requests find decorated definitions across files without line references", () => {
  const w = assemblyFixture({ id: "pt", request: "Por favor, extraia a função limpar para clean.py." },
    { id: "en", request: "Please create both.py with functions normalize and limpar." });
  const one = "@wrapper(1)\r\nasync def limpar():\r\n    return 42\r\n";
  const two = "def normalize(x): return x.strip()\n";
  writeFileSync(join(w.cwd, "first.py"), "# header\r\n" + one + "# footer\r\n");
  writeFileSync(join(w.cwd, "second.py"), two);
  assert.equal(w.assemble().prompt, null);
  assert.equal(readFileSync(join(w.cwd, "clean.py"), "utf8"), one);
  assert.equal(readFileSync(join(w.cwd, "both.py"), "utf8"), two + one);
});

test("free requests defer ambiguous names, wrong kinds and extra instructions", () => {
  const w = assemblyFixture(...["Copy function foo to one.py", "Extraia a classe bar para two.py",
    "Copie bar para three.py e mude o retorno", "Copy unknown into four.py"].map((request,i) => ({id: "j"+i, request})));
  writeFileSync(join(w.cwd, "first.py"), "def foo(): pass\ndef bar(): pass\n");
  writeFileSync(join(w.cwd, "second.py"), "def foo(): pass\n");
  const result = w.assemble();
  assert.equal(result.completed.length, 0);
  assert.equal(result.pending.length, 4);
});

test("an exact @assemble batch bypasses Codex before provider selection", () => {
  const w = assemblyFixture(exactAssembly);
  const result = w.ok("pool", "run", "codex", "--", "exec", "-m", "offline", "@assemble:demo.jobs.json");
  assert.equal(result.completed[0].id, "local");
  assert.deepEqual(result.pending, []);
  assert.deepEqual(readFileSync(join(w.cwd, "out.js")), Buffer.from(w.source));
});
