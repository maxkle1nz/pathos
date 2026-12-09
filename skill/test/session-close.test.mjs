import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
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
    "-c", `core.hooksPath=${join(base, "hooks")}`, "commit", "--allow-empty", "-qm", "Fixture");
  if (telemetry) {
    const sessions = join(env.CODEX_HOME, "sessions");
    mkdirSync(sessions, { recursive: true });
    const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5, total_tokens: 105 };
    const rows = [{ type: "turn_context", payload: { model: "gpt-6.2-sol" } }, {
      type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage } },
    }];
    writeFileSync(join(sessions, `rollout-${SESSION}.jsonl`), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  }
  function run(args, status = 0, folder = cwd) {
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
      cwd: folder, env, encoding: "utf8",
    });
    assert.equal(result.status, status, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
    return result.stdout.trim();
  }
  const json = (args) => JSON.parse(run([...args, "--json"]));
  return { cwd, agent: join(cwd, ".agent"), memory: env.PATHOS_MEMORY_HOME, head: git("rev-parse", "HEAD"), run, json };
}

function steps(stdout, statuses) {
  const lines = stdout.split(/\r?\n/);
  assert.equal(lines.length, LABELS.length, stdout);
  for (const [i, label] of LABELS.entries()) assert.match(lines[i], new RegExp(`^${label}: ${statuses[i]} \\(`));
  return lines;
}

test("session close writes the project's open findings and records the handoff, ficha and native usage", (t) => {
  const { cwd, run, json, head } = fixture(t);
  run(["memory", "init", "demo"]);
  run(["found", "Achado em aberto", "--severity", "alta"]);
  run(["found", "Achado encerrado", "--severity", "baixa"]);
  run(["found", "triage", "fnd-2", "descartar"]);
  run(["found", "Achado de outro projeto", "--severity", "media", "--project", "other"]);
  const subtree = join(cwd, "src");
  mkdirSync(subtree);
  const fichaLines = ["Certo. Abri o build.", "Certo. Conferi o log."];
  steps(run([...CLOSE, "--project", "demo", "--next", "Confira os achados",
    ...fichaLines.flatMap((line) => ["--ficha-line", line])], 0, subtree), ["ok", "ok", "ok", "ok"]);
  const first = json(["memory", "resume", ...STAGE]);
  assert.equal(first.status, "ready");
  assert.equal(first.build, head);
  assert.equal(first.next, "Abra o log");
  assert.equal(first.proof.status, "present");
  assert.match(basename(first.proof.path), /^FECHAMENTO-\d{8}\.md$/);
  const handoff = readFileSync(first.proof.path, "utf8");
  assert.match(handoff, new RegExp(head));
  assert.match(handoff, /Build conferido\n\n## Próximos passos\n\n1\. Abra o log\n2\. Confira os achados/);
  const finding = run(["found", "list", "--open"]);
  assert.ok(handoff.includes(finding));
  assert.doesNotMatch(handoff, /Achado encerrado|Achado de outro projeto/);
  assert.equal(existsSync(join(subtree, ".agent")), false);
  const { fichas } = json(["memory", "ficha", "list"]);
  assert.deepEqual(fichas[0].lines, fichaLines.map((text) => ({ text, verdict: "right" })));
  const [sample] = json(["usage", "report"]);
  assert.equal(sample.mark, "session-close");
  assert.equal(sample.source, "native-codex");
  assert.equal(sample.totalTokens, 105);

  const result = steps(run(CLOSE), ["ok", "ok", "ok", "ok"]);
  assert.match(result[2], /skipped/);
  const second = json(["memory", "resume", ...STAGE]);
  assert.equal(second.status, "ready");
  assert.notEqual(second.revision, first.revision);
  assert.match(basename(second.proof.path), /^FECHAMENTO-\d{8}-2\.md$/);
  assert.equal(readFileSync(first.proof.path, "utf8"), handoff);
  assert.equal(json(["memory", "ficha", "list"]).fichas.length, 1);
});

test("session close dry-run creates neither the handoff nor a catalog", (t) => {
  const { run, agent, memory } = fixture(t, { telemetry: false });
  steps(run([...CLOSE, "--dry-run"]), LABELS.map(() => "dry-run"));
  assert.equal(existsSync(agent), false);
  assert.equal(existsSync(memory), false);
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
