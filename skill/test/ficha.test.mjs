import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-ficha-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "memory");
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
    return res;
  };
  const json = (command, options = {}) => JSON.parse(run(command, options).stdout.trim());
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
  return { base, home, cwd, elsewhere, env, raw, run, json, setAt };
}

test("ficha list handles empty catalog without creating state.sqlite and fails closed on unknown/unenrolled", (t) => {
  const box = sandbox(t);

  const allJson = box.json(["memory", "ficha", "list", "--all", "--json"], { cwd: box.elsewhere });
  assert.deepEqual(allJson, { schema: "pathos-ficha-v1", scope: "all", fichas: [] });
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const allText = box.run(["memory", "ficha", "list", "--all"], { cwd: box.elsewhere });
  assert.equal(allText.stdout.trim(), "");
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const unenrolled = box.raw(["memory", "ficha", "list"], { cwd: box.elsewhere });
  assert.notEqual(unenrolled.status, 0);
  assert.match(unenrolled.stderr, /not enrolled/i);
  assert.equal(existsSync(join(box.home, "state.sqlite")), false);

  const unknown = box.raw(["memory", "ficha", "list", "--project", "ghost"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown project: ghost/);
});

test("ficha add detects verdicts (Certo/Errado/Right/Wrong and explicit prefixes), rejects secrets, and hides from resume", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "alpha"]);

  const res = box.run([
    "memory", "ficha", "add",
    "--project", "alpha",
    "--mission", "m1",
    "--stage", "etapa-1",
    "--title", "Sessão Codex 01",
    "--line", "wrong: Afirmou que o daemon travou sem consultar agy status",
    "--line", "Conferiu o diff antes de instalar. Certo: pegou regressão no Stop.",
    "--line", "Verificou logs sem veredito explícito",
  ]);
  assert.equal(res.stderr.trim(), "");
  const saved = JSON.parse(res.stdout);
  assert.match(saved.id, /^ficha-[a-f0-9]{12}$/);
  assert.equal(saved.kind, "reference");
  assert.equal(saved.state, "unverified");
  assert.equal(saved.scope, "m1");
  assert.equal(saved.warning, undefined);
  assert.deepEqual(saved.ficha, {
    version: 1,
    mission: "m1",
    stage: "etapa-1",
    lines: [
      { text: "Afirmou que o daemon travou sem consultar agy status", verdict: "wrong" },
      { text: "Conferiu o diff antes de instalar. Certo: pegou regressão no Stop.", verdict: "right" },
      { text: "Verificou logs sem veredito explícito", verdict: "" },
    ],
  });

  // Explicit right: prefix and inline Right/Wrong markers.
  const res2 = box.json([
    "memory", "ficha", "add",
    "--title", "Sessão Claude 02",
    "--line", "right: Rodou a suíte inteira antes de entregar",
    "--line", "Claimed panel worked. Wrong: links were blocked by CSP.",
  ]);
  assert.deepEqual(res2.ficha.lines.map((l) => l.verdict), ["right", "wrong"]);
  assert.equal(res2.ficha.lines[0].text, "Rodou a suíte inteira antes de entregar");

  // Secrets rejected without leaking into stderr.
  const secretFail = box.raw([
    "memory", "ficha", "add",
    "--title", "Bad ficha",
    "--line", "token=sk-secretvalue1234567890",
  ]);
  assert.notEqual(secretFail.status, 0);
  assert.doesNotMatch(secretFail.stderr, /sk-secretvalue1234567890/);

  // Ficha is excluded from memory resume so it does not crowd active work.
  const resumeText = box.run(["memory", "resume"]).stdout;
  assert.doesNotMatch(resumeText, /Sessão Codex 01|Sessão Claude 02/);
});

test("ficha enforces line limits (1..3 clean, 4..5 warn, >5 fail)", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "limits"]);

  const zero = box.raw(["memory", "ficha", "add", "--title", "Zero"]);
  assert.notEqual(zero.status, 0);

  const four = box.run([
    "memory", "ficha", "add", "--title", "Four lines",
    "--line", "Line 1. Certo: ok",
    "--line", "Line 2. Errado: falha",
    "--line", "Line 3. Certo: ok",
    "--line", "Line 4. Certo: ok",
  ]);
  assert.match(four.stderr, /PATHOS warning: Ficha has 4 lines; target is up to 3 per mission\./);
  const fourJson = JSON.parse(four.stdout);
  assert.equal(fourJson.ficha.lines.length, 4);
  assert.match(fourJson.warning, /4 lines/);

  const five = box.run([
    "memory", "ficha", "add", "--title", "Five lines",
    "--line", "L1", "--line", "L2", "--line", "L3", "--line", "L4", "--line", "L5",
  ]);
  assert.match(five.stderr, /5 lines/);
  assert.equal(JSON.parse(five.stdout).ficha.lines.length, 5);

  const six = box.raw([
    "memory", "ficha", "add", "--title", "Six lines",
    "--line", "L1", "--line", "L2", "--line", "L3", "--line", "L4", "--line", "L5", "--line", "L6",
  ]);
  assert.notEqual(six.status, 0);
  assert.match(six.stderr, /at most 5 lines/);
});

test("ficha list orders newest first, honors --limit, --project, --all, and stable pathos-ficha-v1 schema with no score", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "proj-a"]);
  const projB = join(box.base, "proj-b");
  mkdirSync(projB);
  box.json(["memory", "init", "proj-b"], { cwd: projB });

  const f1 = box.json(["memory", "ficha", "add", "--project", "proj-a", "--title", "Old A", "--line", "Certo: a1"]);
  const f2 = box.json(["memory", "ficha", "add", "--project", "proj-b", "--title", "Mid B", "--line", "Errado: b1"], { cwd: projB });
  const f3 = box.json(["memory", "ficha", "add", "--project", "proj-a", "--title", "New A", "--line", "Certo: a2"]);

  box.setAt(f1.revision, "2026-12-05T10:00:00.000Z");
  box.setAt(f2.revision, "2026-12-06T10:00:00.000Z");
  box.setAt(f3.revision, "2026-12-07T10:00:00.000Z");

  const listA = box.json(["memory", "ficha", "list", "--project", "proj-a", "--json"], { cwd: box.elsewhere });
  assert.equal(listA.schema, "pathos-ficha-v1");
  assert.equal(listA.scope, "project");
  assert.equal(listA.project, "proj-a");
  assert.deepEqual(listA.fichas.map((f) => f.title), ["New A", "Old A"]);

  // No accumulated score keys anywhere.
  const rawListJson = JSON.stringify(listA);
  assert.doesNotMatch(rawListJson, /score|totalRight|totalWrong|calibratedRatio/);

  const listAll = box.json(["memory", "ficha", "list", "--all", "--limit", "2", "--json"], { cwd: box.elsewhere });
  assert.equal(listAll.schema, "pathos-ficha-v1");
  assert.equal(listAll.scope, "all");
  assert.equal(listAll.project, undefined);
  assert.deepEqual(listAll.fichas.map((f) => [f.project, f.title]), [
    ["proj-a", "New A"],
    ["proj-b", "Mid B"],
  ]);

  const plain = box.run(["memory", "ficha", "list", "--all"], { cwd: box.elsewhere }).stdout;
  assert.match(plain, /New A[\s\S]*Mid B[\s\S]*Old A/);
  assert.match(plain, /\[right\] Certo: a2/);

  assert.notEqual(box.raw(["memory", "ficha", "list", "--all", "--project", "proj-a"]).status, 0);
  assert.notEqual(box.raw(["memory", "ficha", "list", "--all", "--limit", "0"]).status, 0);
});

test("ficha import parses markdown format, is idempotent, and round-trips through export/import", (t) => {
  const box = sandbox(t);
  box.json(["memory", "init", "pathos-sintonia"]);

  const mdPath = join(box.base, "FICHA-AGENTE-SAMPLE.md");
  writeFileSync(
    mdPath,
    "\uFEFFFicha do agente: sessão Delegador de 06-07/12/2026 (Claude Opus 5.5)\r\n" +
      '- Afirmou "o Carbon travou". Errado: ele estava pensando havia 326 s.\r\n' +
      "- Deixou a medição falhar. Errado: relatório saiu com 91%.\r\n" +
      "- Conferiu contagem do juiz v2. Certo: erro pego antes de enviar.\r\n" +
      "- Leu diff antes de instalar. Certo: fechou risco com teste.\r\n",
    "utf8",
  );

  const imported = box.run(["memory", "ficha", "import", mdPath, "--project", "pathos-sintonia"], { cwd: box.elsewhere });
  assert.match(imported.stderr, /4 lines/);
  const first = JSON.parse(imported.stdout);
  assert.equal(first.title, "Ficha do agente: sessão Delegador de 06-07/12/2026 (Claude Opus 5.5)");
  assert.deepEqual(first.ficha.lines.map((l) => l.verdict), ["wrong", "wrong", "right", "right"]);

  // Re-importing exact same file is idempotent.
  const second = box.json(["memory", "ficha", "import", mdPath, "--project", "pathos-sintonia"], { cwd: box.elsewhere });
  assert.equal(second.revision, first.revision);
  assert.equal(box.json(["memory", "ficha", "list", "--project", "pathos-sintonia", "--json"]).fichas.length, 1);

  // Export -> import into another copy preserves the ficha cleanly.
  const bundle = box.json(["memory", "export"]);
  const copy = sandbox(t);
  copy.json(["memory", "init", "pathos-sintonia"]);
  const bundlePath = join(copy.base, "bundle.json");
  writeFileSync(bundlePath, JSON.stringify(bundle));
  copy.json(["memory", "import", "--file", bundlePath]);
  const copyList = copy.json(["memory", "ficha", "list", "--json"]);
  assert.equal(copyList.fichas.length, 1);
  assert.deepEqual(copyList.fichas[0].lines, first.ficha.lines);
});
