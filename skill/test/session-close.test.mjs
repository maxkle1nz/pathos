import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const CLI = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const runAsync = promisify(execFile);
const SESSION = "11111111-2222-4333-8444-555555555555";
const STAGE = ["--mission", "demo/release", "--stage", "smoke"];
const CLOSE = ["session", "close", ...STAGE, "--summary", "Build conferido", "--next", "Abra o log",
  "--client", "codex", "--session", SESSION];
const LABELS = ["handoff", "checkpoint", "ficha", "usage"];

function fixture(t, { telemetry = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "pathos-close-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "work");
  mkdirSync(cwd);
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "memory"), CODEX_HOME: join(base, "codex") };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=PATHOS Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
    "-c", `core.hooksPath=${join(base, "hooks")}`, "commit", "--allow-empty", "-qm", "Merge pull request #42 from example/fixture");
  const transcript = join(env.CODEX_HOME, "sessions", `rollout-${SESSION}.jsonl`);
  if (telemetry) {
    mkdirSync(join(env.CODEX_HOME, "sessions"), { recursive: true });
    const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5, total_tokens: 105 };
    const rows = [{ type: "turn_context", payload: { model: "gpt-6.2-sol" } }, {
      type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage } },
    }];
    writeFileSync(transcript, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  }
  function run(args, status = 0, folder = cwd, overrides = {}) {
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
      cwd: folder, env: { ...env, ...overrides }, encoding: "utf8",
    });
    assert.equal(result.status, status, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
    return result.stdout.trim();
  }
  const json = (args) => JSON.parse(run([...args, "--json"]));
  const concurrent = (args) => runAsync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { cwd, env });
  return { cwd, agent: join(cwd, ".agent"), memory: env.PATHOS_MEMORY_HOME, head: git("rev-parse", "HEAD"),
    run, json, concurrent, transcript };
}

function steps(stdout, statuses) {
  const lines = stdout.split(/\r?\n/);
  assert.equal(lines.length, LABELS.length, stdout);
  for (const [i, label] of LABELS.entries()) assert.match(lines[i], new RegExp(`^${label}: ${statuses[i]} \\(`));
  return lines;
}

test("session close captures local evidence and reuses every step after an identical repeat", (t) => {
  const { cwd, run, json, head, agent, transcript } = fixture(t);
  run(["memory", "init", "demo"]);
  run(["found", "Achado em aberto", "--severity", "alta"]);
  run(["found", "Achado encerrado", "--severity", "baixa"]);
  run(["found", "triage", "fnd-2", "descartar"]);
  run(["found", "Achado de outro projeto", "--severity", "media", "--project", "other"]);
  run(["memory", "decide", "Decisão desta bancada", "--id", "bancada"]);
  run(["mission", "start", "--id", "fixture-mission", "--workspace", cwd, "--agent", "codex:1", "--report", "report.md"]);
  const subtree = join(cwd, "src");
  mkdirSync(subtree);
  const fichaLines = ["Certo. Abri o build.", "Certo. Conferi o log."];
  const args = [...CLOSE, "--project", "demo", "--next", "Confira os achados",
    ...fichaLines.flatMap((line) => ["--ficha-line", line])];
  steps(run(args, 0, subtree), ["ok", "ok", "ok", "ok"]);
  const first = json(["memory", "resume", ...STAGE]);
  assert.equal(first.status, "ready");
  assert.equal(first.build, head);
  assert.equal(first.next, "Abra o log");
  assert.equal(first.proof.status, "present");
  assert.match(basename(first.proof.path), /^FECHAMENTO-\d{8}\.md$/);
  const handoff = readFileSync(first.proof.path, "utf8");
  assert.match(handoff, new RegExp(head));
  assert.match(handoff, /Build conferido\n\n## Próximos passos\n\n1\. Abra o log\n2\. Confira os achados/);
  assert.match(handoff, /\[bancada\] Decisão desta bancada/);
  assert.match(handoff, /\[fixture-mission\] RUNNING/);
  assert.match(handoff, /Merge pull request #42/);
  const finding = run(["found", "list", "--open"]);
  assert.ok(handoff.includes(finding));
  assert.doesNotMatch(handoff, /Achado encerrado|Achado de outro projeto/);
  assert.equal(existsSync(join(subtree, ".agent")), false);
  const { fichas } = json(["memory", "ficha", "list"]);
  assert.deepEqual(fichas[0].lines, fichaLines.map((text) => ({ text, verdict: "right" })));
  const [sample] = json(["usage", "report"]);
  assert.match(sample.mark, /^session-close-[a-f0-9]{24}$/);
  assert.equal(sample.source, "native-codex");
  assert.equal(sample.totalTokens, 105);

  // Closing the client can remove the native source before a repeat.
  rmSync(transcript);
  const result = steps(run(args), ["ok", "ok", "ok", "ok"]);
  assert.match(result[0], /reused/);
  assert.match(result[3], /105 tokens; reused/);
  const second = json(["memory", "resume", ...STAGE]);
  assert.equal(second.revision, first.revision);
  assert.equal(readFileSync(first.proof.path, "utf8"), handoff);
  assert.equal(readdirSync(agent).length, 1);
  assert.equal(json(["memory", "ficha", "list"]).fichas.length, 1);
  assert.deepEqual(json(["usage", "report"]), [sample]);
});

test("session close uses defaults and preserves an earlier handoff when the next action changes", (t) => {
  const { run, json } = fixture(t);
  run(["memory", "init", "demo"]);
  const commands = ["session", "close", "--client", "codex", "--session", SESSION];
  const stage = ["--mission", "demo/session", "--stage", "session-close"];
  const result = steps(run(commands), ["ok", "ok", "ok", "ok"]);
  assert.match(result[2], /pathos memory ficha add/);
  const first = json(["memory", "resume", ...stage]);
  assert.match(first.next, /confirme a próxima ação/);
  const secondArgs = [...commands, "--next", "Revise o build"];
  const preview = run([...secondArgs, "--dry-run"]);
  assert.match(preview, /FECHAMENTO-\d{8}-2\.md/);
  assert.match(preview, /1\. Revise o build/);
  steps(run(secondArgs), ["ok", "ok", "ok", "ok"]);
  const second = json(["memory", "resume", ...stage]);
  assert.notEqual(second.revision, first.revision);
  assert.equal(second.next, "Revise o build");
  assert.match(basename(second.proof.path), /^FECHAMENTO-\d{8}-2\.md$/);
  assert.ok(existsSync(first.proof.path));
  const records = json(["memory", "show", "session-close"]);
  assert.deepEqual(records.find(({ revision }) => revision === second.revision).parents, [first.revision]);
});

test("concurrent closes of the same snapshot converge on one handoff, checkpoint, ficha and sample", async (t) => {
  const { run, json, concurrent, agent } = fixture(t);
  run(["memory", "init", "demo"]);
  const args = [...CLOSE, "--ficha-line", "Certo. Verifiquei a concorrência."];
  const results = await Promise.all([concurrent(args), concurrent(args)]);
  for (const { stdout } of results) steps(stdout.trim(), ["ok", "ok", "ok", "ok"]);
  assert.equal(readdirSync(agent).length, 1);
  assert.equal(json(["memory", "show", "smoke"]).length, 1);
  assert.equal(json(["memory", "ficha", "list"]).fichas.length, 1);
  assert.equal(json(["usage", "report"]).length, 1);
});

test("session close dry-run creates neither the handoff nor a catalog", (t) => {
  const { run, agent, memory } = fixture(t, { telemetry: false });
  const [plan, handoff] = run([...CLOSE, "--dry-run"]).split("\n\n", 2);
  steps(plan, LABELS.map(() => "dry-run"));
  assert.match(handoff, /# Fechamento da sessão/);
  assert.equal(existsSync(agent), false);
  assert.equal(existsSync(memory), false);
});

test("repeating a read-only close queues one usage sample and recovers the checkpoint", (t) => {
  const { run, json, cwd, agent, memory } = fixture(t);
  run(["memory", "init", "demo"]);
  const preloader = `import { DatabaseSync } from 'node:sqlite';
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'BEGIN IMMEDIATE') exec.call(this, 'PRAGMA query_only=ON');
      return exec.call(this, sql);
    };`;
  const readonly = { NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(preloader) };
  const pending = join(memory, "pending");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = steps(run(CLOSE, 1, cwd, readonly), ["ok", "failed", "ok", "ok"]);
    assert.match(result[3], /queued/);
  }
  assert.equal(readdirSync(agent).length, 1);
  assert.equal(readdirSync(pending).length, 1);
  assert.equal(json(["memory", "resume", ...STAGE]).status, "missing");

  const recovered = steps(run(CLOSE), ["ok", "ok", "ok", "ok"]);
  assert.match(recovered[3], /105 tokens; reused/);
  assert.equal(json(["memory", "resume", ...STAGE]).proof.status, "present");
  assert.equal(json(["usage", "report"]).length, 1);
  assert.deepEqual(readdirSync(pending), []);
});

test("session close continues with ficha and usage when the handoff cannot be written", (t) => {
  const { run, json, agent } = fixture(t);
  run(["memory", "init", "demo"]);
  writeFileSync(agent, "occupied");
  const result = steps(run([...CLOSE, "--ficha-line", "Certo. Build conferido."], 1), ["failed", "failed", "ok", "ok"]);
  assert.match(result[1], /Handoff unavailable/);
  assert.equal(readFileSync(agent, "utf8"), "occupied");
  assert.equal(json(["memory", "resume", ...STAGE]).status, "missing");
  assert.equal(json(["memory", "ficha", "list"]).fichas.length, 1);
  assert.equal(json(["usage", "report"]).length, 1);
});

test("session close preserves the handoff and checkpoint when ficha and usage fail", (t) => {
  const { run, json, agent } = fixture(t, { telemetry: false });
  run(["memory", "init", "demo"]);
  steps(run([...CLOSE, ...Array.from({ length: 6 }, (_, i) => ["--ficha-line", `Linha ${i}`]).flat()], 1),
    ["ok", "ok", "failed", "failed"]);
  assert.equal(readdirSync(agent).length, 1);
  assert.equal(json(["memory", "resume", ...STAGE]).proof.status, "present");
});
