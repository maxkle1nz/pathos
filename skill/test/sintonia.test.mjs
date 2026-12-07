import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-sintonia-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "memory");
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: home,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID"]) {
    delete env[name];
  }
  const raw = (command) => spawnSync(node, [...nodeArgs, cli, ...command], { env, cwd, encoding: "utf8" });
  const run = (command) => {
    const res = raw(command);
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
  };
  const card = (name, body) => {
    const path = join(base, name);
    writeFileSync(path, body, "utf8");
    return path;
  };
  const sendHook = (client, payload) => execFileSync(node, [...nodeArgs, hook, client], {
    env, encoding: "utf8", input: JSON.stringify(payload),
  });
  const context = (client) => {
    const out = sendHook(client, { hook_event_name: "SessionStart", session_id: "s-" + client, source: "startup", cwd });
    if (!out.trim()) return "";
    const parsed = JSON.parse(out);
    return client === "antigravity" ? parsed.injectSteps[0].systemMessage.systemMessage : parsed.hookSpecificOutput.additionalContext;
  };
  return { base, home, cwd, raw, run, card, context };
}

test("sintonia set/show roundtrip for --user and --project, supersede keeps history", (t) => {
  const box = sandbox(t);
  assert.equal(box.run(["memory", "sintonia", "show", "--user"]), "No sintonia card yet.");
  const first = JSON.parse(box.run(["memory", "sintonia", "set", "--user", "--file",
    box.card("u1.md", "Escreve rápido: \"vai\" é aprovação.\r\nNão imite a gíria.\n"), "--source", "letters/SINTONIA.md"]));
  assert.equal(first.id, "sintonia");
  assert.equal(first.kind, "reference");
  assert.equal(first.state, "unverified");
  assert.equal(first.detail, "Escreve rápido: \"vai\" é aprovação.\nNão imite a gíria.");
  assert.equal(first.evidence.label, "SINTONIA.md");
  const shown = box.run(["memory", "sintonia", "show", "--user"]);
  assert.match(shown, /^## Sintonia · usuário · \d{4}-\d\d-\d\d\nEscreve rápido/);
  assert.match(shown, /Fonte completa: .*letters[/\\]SINTONIA\.md$/);

  const second = JSON.parse(box.run(["memory", "sintonia", "set", "--user", "--file", box.card("u2.md", "Confiança alta: despachar sem perguntar.")]));
  assert.deepEqual(second.parents, [first.revision]);
  const current = box.run(["memory", "sintonia", "show", "--user"]);
  assert.match(current, /Confiança alta/);
  assert.doesNotMatch(current, /Escreve rápido/);
  const history = box.run(["memory", "sintonia", "show", "--user", "--history"]);
  assert.ok(history.indexOf("Confiança alta") < history.indexOf("Escreve rápido"), "newest first");
  assert.match(history, new RegExp("revisão " + first.revision));

  // Project scope: unknown --project fails closed; enrolled cwd and explicit --project both work.
  const unknown = box.raw(["memory", "sintonia", "set", "--project", "ghost", "--file", box.card("p0.md", "x")]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Unknown project: ghost/);
  const notEnrolled = box.raw(["memory", "sintonia", "set", "--file", box.card("p0b.md", "x")]);
  assert.notEqual(notEnrolled.status, 0);
  assert.match(notEnrolled.stderr, /not enrolled/);
  box.run(["memory", "init", "alpha"]);
  box.run(["memory", "sintonia", "set", "--file", box.card("p1.md", "Humor do projeto: energizado, atento ao custo.")]);
  assert.match(box.run(["memory", "sintonia", "show", "--project", "alpha"]), /^## Sintonia · alpha · .*\nHumor do projeto/);
  assert.match(box.run(["memory", "sintonia", "show", "--user"]), /Confiança alta/);
  const both = box.raw(["memory", "sintonia", "show", "--user", "--project", "alpha"]);
  assert.notEqual(both.status, 0);

  // The card is not repeated as a resume line.
  assert.doesNotMatch(box.run(["memory", "resume"]), /Humor do projeto/);
});

test("sintonia refuses cards over 1400 bytes and secret-looking text", (t) => {
  const box = sandbox(t);
  const big = box.raw(["memory", "sintonia", "set", "--user", "--file", box.card("big.md", "é".repeat(701))]);
  assert.notEqual(big.status, 0);
  assert.match(big.stderr, /1402 bytes; the limit is 1400/);
  const secret = box.raw(["memory", "sintonia", "set", "--user", "--file", box.card("s.md", "Notas\napi_key = abcdef123456")]);
  assert.notEqual(secret.status, 0);
  assert.match(secret.stderr, /sensitive field: sintonia card/);
  const exact = box.raw(["memory", "sintonia", "set", "--user", "--file", box.card("ok.md", "é".repeat(700))]);
  assert.equal(exact.status, 0, exact.stderr);
});

test("sintonia refuses a 1401-byte card", (t) => {
  const box = sandbox(t);
  const over = box.raw(["memory", "sintonia", "set", "--user", "--file", box.card("over1.md", "a".repeat(1401))]);
  assert.notEqual(over.status, 0);
  assert.match(over.stderr, /1401 bytes; the limit is 1400/);
});

test("SessionStart delivers a 1400-byte card whole (with source line) for claude and codex", (t) => {
  const box = sandbox(t);
  box.run(["memory", "init", "alpha"]);
  assert.doesNotMatch(box.context("claude"), /Sintonia/);

  const lastLine = "Última linha preservada: não imite a gíria.";
  const fullCard = "U".repeat(1400 - Buffer.byteLength("\n" + lastLine, "utf8")) + "\n" + lastLine;
  assert.equal(Buffer.byteLength(fullCard, "utf8"), 1400);
  box.run(["memory", "sintonia", "set", "--user", "--file", box.card("u.md", fullCard), "--source", "SINTONIA-full.md"]);
  box.run(["memory", "sintonia", "set", "--file", box.card("p.md", "Projeto alpha: humor calmo.")]);
  for (const client of ["claude", "codex"]) {
    const text = box.context(client);
    assert.match(text, /^# PATHOS · Sintonia/, client);
    const userAt = text.indexOf("## Sintonia · usuário");
    const projectAt = text.indexOf("## Sintonia · alpha");
    assert.ok(userAt > 0 && projectAt > userAt, client + ": user card before project card");
    const userSection = text.slice(userAt, text.indexOf("\n\n", userAt));
    assert.ok(userSection.includes(fullCard), client + ": 1400-byte body delivered whole");
    assert.doesNotMatch(userSection, /…/, client + ": no truncation marker on 1400-byte card");
    assert.match(userSection, /Última linha preservada: não imite a gíria\.\nFonte completa: .*SINTONIA-full\.md$/, client + ": last line and source line present");
    assert.match(text, /Projeto alpha: humor calmo\./);
  }
});

test("SessionStart clips legacy stored cards over 1400 bytes and keeps the source line", (t) => {
  const box = sandbox(t);
  box.run(["memory", "sintonia", "set", "--user", "--file", box.card("u.md", "seed"), "--source", "SINTONIA-full.md"]);
  const db = new DatabaseSync(join(box.home, "state.sqlite"));
  try {
    const row = db.prepare("SELECT revision, payload FROM events WHERE project='_user'").get();
    const payload = JSON.parse(row.payload);
    payload.detail = "U".repeat(1500);
    db.prepare("UPDATE events SET payload=? WHERE project='_user' AND revision=?").run(JSON.stringify(payload), row.revision);
  } finally {
    db.close();
  }
  for (const client of ["claude", "codex"]) {
    const text = box.context(client);
    const userAt = text.indexOf("## Sintonia · usuário");
    assert.ok(userAt > 0, client);
    const userSection = text.slice(userAt);
    const lines = userSection.split("\n");
    assert.equal(Buffer.byteLength(lines[1], "utf8"), 1400, client + ": legacy body clipped to 1400 bytes");
    assert.match(userSection, /U…\nFonte completa: .*SINTONIA-full\.md$/, client + ": clipped legacy body keeps the source line");
  }
});

test("SessionStart never injects the Sintonia block for antigravity, but keeps decisions", (t) => {
  const box = sandbox(t);
  box.run(["memory", "init", "alpha"]);
  box.run(["memory", "sintonia", "set", "--user", "--file", box.card("u.md", "Cartão do usuário.")]);
  box.run(["memory", "sintonia", "set", "--file", box.card("p.md", "Projeto alpha: humor calmo.")]);
  box.run(["memory", "decide", "Usar SQLite local", "--client", "codex"]);
  for (const client of ["claude", "codex"]) assert.match(box.context(client), /PATHOS · Sintonia/, client);
  const agy = box.context("antigravity");
  assert.doesNotMatch(agy, /PATHOS · Sintonia/);
  assert.doesNotMatch(agy, /Cartão do usuário|humor calmo/);
  assert.match(agy, /Usar SQLite local/);
});
