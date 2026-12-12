import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promiseEvidence, promiseKeywords } from "../bin/promise-evidence.mjs";
import { judgeVerdict, scoreRows } from "../bin/promise-verify.mjs";
import { isGenericAgentCommitment, validateMoments } from "../bin/memory-headlight.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-verify-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "repo");
  mkdirSync(cwd);
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: join(base, "memory"),
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
    CEREBRAS_API_KEY: "",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const commit = (file, body, message) => {
    writeFileSync(join(cwd, file), body);
    git("add", file);
    git("commit", "-q", "-m", message);
    return git("rev-parse", "--short=7", "HEAD");
  };
  git("init", "-q", "-b", "main");
  commit("README", "x\n", "initial");
  const run = (script, args, input) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args],
    { cwd, env, input, encoding: "utf8" });
  const pathos = (...args) => {
    const result = run(cli, args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const raw = (...args) => run(cli, args);
  pathos("memory", "init", "demo");
  return { base, cwd, git, commit, pathos, raw, run };
}

test("verify lists finding, PR, commit, branch and keyword candidates without closing anything", (t) => {
  const box = sandbox(t);
  box.pathos("found", "primeiro achado de teste", "--severity", "baixa");
  box.pathos("found", "segundo achado de teste", "--severity", "baixa");
  // The evidence scanner ignores all-digit or all-letter hex tokens, so retry until the short sha mixes both.
  let fix = box.commit("a.txt", "a\n", "fix: corrige leitura do arquivo");
  for (let n = 1; !(/\d/.test(fix) && /[a-f]/.test(fix)); n++) fix = box.commit("a.txt", `a${n}\n`, "fix: corrige leitura do arquivo");
  box.pathos("found", "triage", "fnd-1", "resolvido", "--ref", fix);
  box.pathos("memory", "promise", "marcar fnd-1 como resolvido", "--id", "p-finding");
  box.pathos("memory", "promise", "marcar fnd-1 e fnd-2 como resolvidos", "--id", "p-partial");
  box.git("checkout", "-q", "-b", "feat/painel-novo");
  box.commit("b.txt", "b\n", "add painel");
  box.git("checkout", "-q", "main");
  box.git("merge", "-q", "--no-ff", "feat/painel-novo", "-m", "Merge pull request #7 from owner/feat/painel-novo");
  box.pathos("memory", "promise", "mesclar a PR #7 do painel", "--id", "p-pr");
  box.pathos("memory", "promise", "entregar o ramo feat/painel-novo", "--id", "p-branch");
  box.pathos("memory", "promise", "subir o commit " + fix + " na main", "--id", "p-commit");
  box.pathos("memory", "promise", "documentar exportacao relatorio mensal", "--id", "p-words");
  box.pathos("memory", "promise", "algo sem nenhuma evidencia local", "--id", "p-none");
  box.commit("c.txt", "c\n", "docs: documentar exportacao do relatorio mensal");

  const out = JSON.parse(box.pathos("memory", "promises", "verify", "--json"));
  const byId = Object.fromEntries(out.candidates.map((c) => [c.id, c]));
  assert.equal(out.open, 7);
  assert.deepEqual(Object.keys(byId).sort(), ["p-branch", "p-commit", "p-finding", "p-pr", "p-words"]);
  assert.equal(byId["p-finding"].evidence[0].kind, "finding");
  assert.match(byId["p-finding"].evidence[0].short, /fnd-1 resolvido/);
  assert.equal(byId["p-pr"].evidence[0].kind, "pr");
  assert.equal(byId["p-branch"].evidence[0].kind, "branch");
  assert.equal(byId["p-commit"].evidence[0].commit, fix);
  assert.equal(byId["p-words"].strength, "fraca");
  assert.equal(byId["p-words"].evidence[0].kind, "keywords");
  const text = box.pathos("memory", "promises", "verify");
  assert.match(text, /nada foi fechado/);
  assert.equal(JSON.parse(box.pathos("memory", "promises", "--json")).length, 7);
});

test("SessionStart marks candidates with a conferir suffix inside the byte budget", (t) => {
  const box = sandbox(t);
  box.pathos("found", "achado para conferir", "--severity", "baixa");
  box.pathos("found", "triage", "fnd-1", "descartar");
  box.pathos("memory", "promise", "marcar fnd-1 como resolvido " + "x".repeat(500), "--id", "p-long");
  const result = box.run(hook, ["claude"], JSON.stringify({ hook_event_name: "SessionStart", cwd: box.cwd, source: "startup" }));
  assert.equal(result.status, 0, result.stderr);
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  const block = context.split("\n\n").find((part) => part.startsWith("# PATHOS · Falado e não feito"));
  assert.match(block, /\(conferir: fnd-1 descartado\)/);
  assert.ok(Buffer.byteLength(block) <= 600 + 8, "block stays within PROMISE_BYTES");
});

test("--apply closes one candidate with its proof and records the score", (t) => {
  const box = sandbox(t);
  box.pathos("found", "achado", "--severity", "baixa");
  box.pathos("found", "triage", "fnd-1", "descartar");
  box.pathos("memory", "promise", "marcar fnd-1 como resolvido", "--id", "p-one");
  box.pathos("memory", "promise", "algo sem evidencia", "--id", "p-two");
  const bad = box.raw("memory", "promises", "verify", "--apply", "p-two");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /No candidate evidence/);
  const batch = box.raw("memory", "promises", "verify", "--apply", "p-one,p-two");
  assert.notEqual(batch.status, 0);
  const applied = JSON.parse(box.pathos("memory", "promises", "verify", "--apply", "p-one"));
  assert.equal(applied.applied, "p-one");
  assert.match(applied.proof, /fnd-1 descartado/);
  const open = JSON.parse(box.pathos("memory", "promises", "--json")).map((p) => p.id);
  assert.deepEqual(open, ["p-two"]);
  const score = JSON.parse(box.pathos("memory", "promises", "verify", "--score", "--json")).score;
  assert.deepEqual(score.finding, { proposals: 0, confirmed: 1, rejected: 0, pending: 0 });
});

test("--judge is offline by default and accepts only quoted verdicts", (t) => {
  const box = sandbox(t);
  box.pathos("memory", "promise", "documentar exportacao relatorio mensal", "--id", "p-words");
  const sha = box.commit("doc.md", "Exportacao do relatorio mensal em CSV\n", "docs: documentar exportacao do relatorio mensal");
  const review = JSON.parse(box.pathos("memory", "promises", "verify", "--judge", "p-words"));
  assert.equal(review.status, "review-excerpt");
  assert.equal(review.commit, sha);
  assert.match(review.excerpt, /^Promessa: documentar/);
  const wrong = box.raw("memory", "promises", "verify", "--judge", "p-words", "--send-reviewed", "0".repeat(64));
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /excerpt changed/);

  const noQuote = join(box.base, "noquote.json");
  writeFileSync(noQuote, JSON.stringify({ verdict: "resolved", quote: "linha inventada que nao existe" }));
  const discarded = JSON.parse(box.pathos("memory", "promises", "verify", "--judge", "p-words", "--response", noQuote));
  assert.equal(discarded.status, "discarded");

  const good = join(box.base, "good.json");
  writeFileSync(good, JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdict: "resolved", quote: "+Exportacao do relatorio mensal em CSV" }) } }] }));
  const proposal = JSON.parse(box.pathos("memory", "promises", "verify", "--judge", "p-words", "--response", good));
  assert.equal(proposal.status, "proposal");
  assert.equal(proposal.review, "pending");
  assert.equal(JSON.parse(box.pathos("memory", "promises", "--json")).length, 1, "judge never closes");
  let score = JSON.parse(box.pathos("memory", "promises", "verify", "--score", "--json")).score;
  assert.deepEqual(score.judge, { proposals: 1, confirmed: 0, rejected: 0, pending: 1 });
  box.pathos("memory", "promises", "verify", "--reject", "p-words");
  score = JSON.parse(box.pathos("memory", "promises", "verify", "--score", "--json")).score;
  assert.equal(score.keywords.rejected, 1);
  assert.equal(score.judge.pending, 0);
});

test("evidence helpers: keywords, judge quotes and score rows", () => {
  assert.deepEqual(promiseKeywords("Agent committed to marcar fnd-14 como resolvido"), ["marcar", "resolvido"]);
  assert.equal(promiseEvidence({ id: "x", title: "marcar fnd-3" }, { findings: new Map([["fnd-3", "open"]]) }), null);
  assert.equal(judgeVerdict("a\nlinha de prova\n", { verdict: "resolved", quote: "linha de prova" }).status, "proposal");
  assert.equal(judgeVerdict("a\n", { verdict: "resolved" }).status, "discarded");
  assert.equal(judgeVerdict("a\n", { verdict: "unsure", quote: "a" }).status, "abstained");
  const rows = [
    { project: "p", id: "a", source: "judge", proposal: true },
    { project: "p", id: "a", source: "judge", outcome: "confirmed" },
    { project: "p", id: "b", source: "judge", proposal: true },
  ];
  assert.deepEqual(scoreRows(rows).judge, { proposals: 2, confirmed: 1, rejected: 0, pending: 1 });
});

test("headlight drops generic agent commitments without a concrete object", () => {
  assert.equal(isGenericAgentCommitment("Agent committed to reading the brief and following the steps"), true);
  assert.equal(isGenericAgentCommitment("O agente se comprometeu a seguir o plano"), true);
  assert.equal(isGenericAgentCommitment("Agent committed to closing fnd-14 and fnd-17"), false);
  assert.equal(isGenericAgentCommitment("Agent committed to editing skill/bin/memory.mjs"), false);
  assert.equal(isGenericAgentCommitment("Agent committed to run `npm test`"), false);
  assert.equal(isGenericAgentCommitment("Agent committed to merging PR #93"), false);
  assert.equal(isGenericAgentCommitment("Escrever as notas de release"), false);
  const turns = [{ user: "faz isso", asked: "Vou ler o brief e seguir os passos.", reacted: "" }];
  const base = { kind: "commitment", by: "agent", quote: "Vou ler o brief e seguir os passos.", effect: "e", novelty: "new" };
  const { kept, rejected } = validateMoments([
    { ...base, observation: "Agent committed to reading the brief and following the steps" },
  ], turns);
  assert.equal(kept.length, 0);
  assert.equal(rejected[0].reason, "generic agent commitment without a concrete object");
});

test("a PR number on a user-level promise is weak evidence; on a project promise it is strong", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "pathos-pr-weak-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "Merge pull request #96 from owner/branch");
  const title = "mesclar a PR #96";
  const user = promiseEvidence({ id: "u", title, project: "_user" }, { repo });
  const scoped = promiseEvidence({ id: "p", title, project: "pathos" }, { repo });
  assert.ok(user && scoped, "PR #96 is merged in the temporary history");
  assert.equal(user.strength, "fraca");
  assert.match(user.evidence[0].reason, /confirme que é o mesmo/);
  assert.equal(scoped.strength, "forte");
});
