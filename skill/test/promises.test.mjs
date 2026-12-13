import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const install = fileURLToPath(new URL("../bin/memory-install.mjs", import.meta.url));
const clients = ["claude", "codex", "antigravity"];
const header = "# PATHOS · Falado e não feito";

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-promises-"));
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
  const run = (script, args, input) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args], {
    cwd, env, input, encoding: "utf8", windowsHide: true,
  });
  const checked = (result) => {
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const raw = (...args) => run(cli, ["memory", ...args]);
  const memory = (...args) => checked(raw(...args));
  const json = (...args) => JSON.parse(memory(...args));
  const send = (client, event, source = "compact", workspace = cwd) => {
    const payload = client === "antigravity" ? { hookEventName: event, workspacePaths: [workspace] }
      : { hook_event_name: event, cwd: workspace };
    const out = checked(run(hook, [client], JSON.stringify({ ...payload, source })));
    if (!out || (event === "PreCompact" && client !== "antigravity")) return out;
    const parsed = JSON.parse(out);
    return client === "antigravity" ? parsed.injectSteps[0].systemMessage.systemMessage : parsed.hookSpecificOutput.additionalContext;
  };
  const backdate = (event, days) => {
    const db = new DatabaseSync(join(home, "state.sqlite"));
    try {
      const at = new Date(Date.now() - days * 86400000 - 60000).toISOString();
      db.prepare("UPDATE events SET payload=? WHERE revision=?").run(JSON.stringify({ ...event, at }), event.revision);
    } finally {
      db.close();
    }
  };
  return { base, home, raw, memory, json, send, backdate, run, checked };
}

test("promise lifecycle, scope, age, and validation through the CLI", (t) => {
  const box = sandbox(t);
  const global = box.json("promise", "Conferir o catálogo", "--user", "--by", "user", "--quote=Vou conferir A=B");
  assert.match(global.id, /^promise-[a-f\d]{12}$/);
  assert.equal(global.quote, "Vou conferir A=B");
  assert.equal(box.json("promise", "Conferir o catálogo", "--user", "--by", "user", "--quote=Vou conferir A=B").revision, global.revision);
  box.json("init", "falado-test");
  const local = box.json("promise", "Rever o build", "--id", "build", "--by", "agent");
  const localDrop = box.json("promise", "Trocar o tema", "--id", "tema");
  const globalDrop = box.json("promise", "Agendar a conversa", "--user", "--id", "conversa");
  for (const event of [global, local, localDrop, globalDrop]) {
    assert.equal(event.kind, "pending");
    assert.equal(event.scope, "falado");
    assert.equal(event.state, "open");
  }
  assert.equal(global.by, "user");
  assert.equal(local.by, "agent");
  box.backdate(global, 4);
  box.backdate(local, 2);
  box.backdate(globalDrop, 7);
  assert.deepEqual(box.json("promises", "--all", "--json").map(({ id, ageDays }) => [id, ageDays]), [
    [globalDrop.id, 7], [global.id, 4], [local.id, 2], [localDrop.id, 0],
  ]);
  assert.match(box.memory("promises", "--user"), /Agendar a conversa \(há 7 d/);
  assert.deepEqual(box.json("promises", "--json").map(({ id }) => id), [local.id, localDrop.id]);
  assert.deepEqual(box.json("promises", "--user", "--json").map(({ id }) => id), [globalDrop.id, global.id]);
  for (const [event, flag, note, scope] of [
    [global, "--done", "Lista conferida", ["--user"]], [local, "--done", "Build passou", []],
    [globalDrop, "--drop", "Agenda cancelada", ["--user"]], [localDrop, "--drop", "Mantemos o tema", []],
  ]) {
    const closed = box.json("promise", flag, event.id, flag === "--done" ? "--proof" : "--reason", note, ...scope);
    assert.equal(closed.state, "closed");
    assert.equal(closed.id, event.id);
    assert.deepEqual(closed.parents, [event.revision]);
    assert.equal(closed.quote, event.quote);
    assert.equal(closed.detail, (flag === "--done" ? "Concluído: " : "Descartado: ") + note);
  }
  assert.deepEqual(box.json("promises", "--all", "--json"), []);
  const reopened = box.json("promise", "Conferir o catálogo", "--user");
  assert.equal(reopened.id, global.id);
  assert.equal(reopened.parents.length, 1);
  assert.equal(box.raw("promise", "Guardar token=synthetic-secret").status, 1);
  assert.match(box.raw("promise", "Guardar acesso", "--quote", "token=synthetic-secret").stderr, /Invalid or sensitive field: quote/);
  assert.match(box.raw("promise", "a".repeat(601)).stderr, /Invalid or sensitive field: title/);
  assert.match(box.raw("promise", "Revisar", "--quote", "a".repeat(601)).stderr, /Invalid or sensitive field: quote/);
});

test("hooks prioritize current project then age, within 600 UTF-8 bytes, across starts and compaction", (t) => {
  const box = sandbox(t);
  box.json("init", "falado-hooks");
  for (const client of clients) assert.doesNotMatch(box.send(client, "SessionStart"), /Falado e não feito/);
  const long = "🧩".repeat(78);
  for (const [index, days] of [3, 1, 4, 2].entries()) {
    const id = "p" + index + "x".repeat(94);
    box.backdate(box.json("promise", `Promessa ${index} ${long}`, "--id", id, ...(index % 2 === 0 ? ["--user"] : [])), days);
  }
  const block = (context) => context.split("\n\n").find((part) => part.startsWith(header)) ?? "";
  const direct = block(box.send("codex", "SessionStart"));
  assert.ok(Buffer.byteLength(direct) <= 600);
  const [heading, ...lines] = direct.split("\n");
  assert.equal(heading, `${header} (4 abertos)`);
  assert.deepEqual(lines.map((line) => line.match(/^· Promessa (\d).*… \(há (\d) d · p\1x{94}\)$/u)?.slice(1)), [
    ["3", "2"], ["1", "1"], ["2", "4"],
  ]);
  for (const client of clients) {
    for (const source of ["startup", "resume", "compact", "clear"]) {
      const context = box.send(client, "SessionStart", source);
      assert.equal(block(context), direct);
      assert.doesNotMatch(context, /Promessa 0/);
      assert.equal(context.match(/Promessa 3/g)?.length, 1);
    }
    const pre = box.send(client, "PreCompact");
    assert.ok(pre.includes(direct));
    assert.equal(pre.match(/Promessa 3/g)?.length, 1);
  }
  assert.match(box.send("claude", "SessionStart", "compact", box.base), /Falado e não feito \(2 abertos\).*projeto indefinido/);
  for (const index of [0, 1, 2, 3]) {
    box.json("promise", "--done", "p" + index + "x".repeat(94), ...(index % 2 === 0 ? ["--user"] : []));
  }
  for (const client of clients) {
    assert.doesNotMatch(box.send(client, "SessionStart"), /Falado e não feito/);
    assert.doesNotMatch(box.send(client, "PreCompact"), /Falado e não feito/);
  }
});

test("hook prioritizes human decisions within the project and marks unknown project", (t) => {
  const box = sandbox(t);
  box.json("init", "priority-test");
  const old = box.json("promise", "Tarefa antiga", "--id", "old");
  box.backdate(old, 10);
  box.json("promise", "Aguardar (decisão do usuário)", "--id", "decision");
  box.json("promise", "Pessoa executa", "--id", "person", "--by", "user");
  box.json("promise", "Global antiga", "--id", "global", "--user");
  const notice = box.send("codex", "SessionStart");
  assert.ok(notice.indexOf("decision") < notice.indexOf("old"));
  assert.ok(notice.indexOf("person") < notice.indexOf("old"));
  assert.doesNotMatch(notice, /Global antiga/);
  const unknown = box.send("codex", "SessionStart", "compact", box.base);
  assert.match(unknown, /projeto indefinido\. Apenas gerais/);
  assert.match(unknown, /Global antiga/);
});

test("Antigravity preview registers PreCompact and the hooks survive unreadable memory", (t) => {
  const box = sandbox(t);
  const config = join(box.base, "hooks.json");
  const preview = JSON.parse(box.checked(box.run(install, ["antigravity", "--preview", config])));
  assert.match(preview.added.PreCompact.command, /memory-hook\.mjs.*antigravity/);
  mkdirSync(box.home);
  writeFileSync(join(box.home, "state.sqlite"), "invalid database");
  for (const client of clients) {
    assert.equal(box.send(client, "SessionStart"), "");
    assert.equal(box.send(client, "PreCompact"), "");
  }
});
