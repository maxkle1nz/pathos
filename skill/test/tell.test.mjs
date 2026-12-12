import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { unreadTells } from "../bin/tell-state.mjs";

const script = (name) => fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url));
const HOUR = 3_600_000;

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-tell-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "memory"), LOCALAPPDATA: join(base, "appdata"),
    PATHOS_TELL_CLIENT: "cli", PATHOS_TELL_URGENT_HOURS: "", PATHOS_HEADLIGHT_SWEEP: "0",
    PATHOS_STATUSLINE_REFRESH: "off", NO_COLOR: "1" };
  const dirs = { alfa: join(base, "alfa"), beta: join(base, "beta") };
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const run = (name, args, cwd, input) => {
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script(name), ...args], {
      cwd, env, input, encoding: "utf8",
    });
    assert.ifError(result.error);
    return result;
  };
  for (const [slug, dir] of Object.entries(dirs)) assert.equal(run("pathos", ["memory", "init", slug], dir).status, 0);
  const cli = (cwd, ...args) => run("pathos", args, cwd);
  const json = (cwd, ...args) => {
    const result = cli(cwd, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { dirs, env, cli, json, db: () => new DatabaseSync(join(env.PATHOS_MEMORY_HOME, "state.sqlite")),
    hook: (cwd, client = "claude", source = "startup") => run("memory-hook", [client], cwd,
      JSON.stringify({ hook_event_name: "SessionStart", cwd, source })).stdout,
    status: (cwd) => run("statusline", [], dirs.alfa, JSON.stringify({ workspace: { current_dir: cwd } })).stdout,
  };
}

test("tell tracks reader, resolver and note; alerts never inject peer text", (t) => {
  const box = sandbox(t);
  const { alfa, beta } = box.dirs;
  const message = "o cliente vigente e o 0.16";
  const sent = box.json(alfa, "tell", "beta", message, "--from", "delegador-alfa", "--client", "hermes");
  assert.equal(sent.state, "novo");
  assert.equal(sent.senderClient, "hermes");
  assert.match(box.cli(beta, "tell", "list").stdout, /delegador-alfa: .*\[novo\]/);
  assert.equal(box.cli(beta, "tell", "list", "--client", "hermes").stdout.trim(), "");
  assert.notEqual(box.cli(beta, "tell", "read", sent.id, "--client", "hermes").status, 0);
  assert.doesNotMatch(box.hook(alfa), /Recados/);
  assert.doesNotMatch(box.hook(beta, "claude", "clear"), /cliente vigente/);
  assert.match(box.hook(beta, "claude", "clear"), /Recados não lidos: 1 · tell-1/);
  assert.match(box.cli(beta, "memory", "resume").stdout, /Recados não lidos: 1 · tell-1/);
  assert.match(box.status(beta), /✉ 1/);
  assert.doesNotMatch(box.status(alfa), /✉/);

  const read = box.json(beta, "tell", "read", sent.id, "--client", "claude");
  assert.equal(read.state, "lido");
  assert.equal(read.readBy, "claude");
  assert.ok(Number.isFinite(Date.parse(read.readAt)));
  assert.deepEqual(box.json(beta, "tell", "read", sent.id), read, "first reader is retained");
  assert.doesNotMatch(box.status(beta), /✉/);
  assert.doesNotMatch(box.hook(beta), /Recados/);
  assert.match(box.cli(beta, "tell", "list").stdout, /\[lido\]/);
  const done = box.json(beta, "tell", "done", sent.id, "--note", "recebido", "--client", "codex-delegator");
  assert.equal(done.state, "resolvido");
  assert.equal(done.resolvedBy, "codex-delegator");
  assert.ok(Date.parse(done.resolvedAt) >= Date.parse(read.readAt));
  assert.equal(box.cli(beta, "tell", "list").stdout.trim(), "");
  const [stored] = box.json(beta, "tell", "list", "--json", "--history");
  for (const [key, val] of Object.entries(done)) assert.equal(stored[key], val, key);
  assert.notEqual(box.cli(beta, "tell", "done", sent.id).status, 0);
});

test("addressing and overdue alerts use the recipient and configurable age", (t) => {
  const box = sandbox(t);
  const { alfa, beta } = box.dirs;
  const first = box.json(alfa, "tell", "beta", "urgente", "--to", "claude", "--urgent");
  const second = box.json(alfa, "tell", "beta", "outro", "--to", "claude");
  const third = box.json(alfa, "tell", "beta", "privado", "--to", "codex-delegator");
  assert.doesNotMatch(box.hook(beta), new RegExp(third.id));
  assert.match(box.hook(beta), /Recados não lidos: 2 · tell-2, tell-1/);
  assert.equal(box.json(beta, "tell", "list", "--json").length, 0);
  assert.notEqual(box.cli(beta, "tell", "done", first.id).status, 0);
  const options = { cwd: beta, client: "claude", env: box.env };
  const at = Date.parse(first.at);
  assert.deepEqual(unreadTells({ ...options, now: at + 4 * HOUR }), { count: 2, overdue: 0, newestIds: [second.id, first.id] });
  assert.equal(unreadTells({ ...options, now: at + 4 * HOUR + 1 }).overdue, 1);
  assert.equal(unreadTells({ ...options, now: at + 2 * HOUR, env: { ...box.env, PATHOS_TELL_URGENT_HOURS: "1" } }).overdue, 1);
  const db = box.db();
  db.prepare("UPDATE autoclear SET payload=json_set(payload,'$.at',?) WHERE seq=1").run(new Date(Date.now() - 5 * HOUR).toISOString());
  db.close();
  assert.match(box.status(beta), /✉! 1\/2/);
  assert.match(box.cli(beta, "tell", "list", "--client", "claude").stdout, /urgente atrasado/);
  const done = box.json(beta, "tell", "done", first.id, "--client", "claude");
  assert.equal(done.readBy, done.resolvedBy);
  assert.equal(done.readAt, done.resolvedAt);
  assert.match(box.status(beta), /✉ 1/);
});

test("legacy tells keep their ids and closed tells do not become unread", (t) => {
  const box = sandbox(t);
  const { beta } = box.dirs;
  const db = box.db();
  db.exec("CREATE TABLE autoclear (project TEXT, seq INTEGER PRIMARY KEY, kind TEXT, payload TEXT)");
  const insert = (kind, payload) => db.prepare("INSERT INTO autoclear (project, kind, payload) VALUES ('beta', ?, ?)").run(kind, JSON.stringify(payload));
  const at = "2026-01-01T00:00:00.000Z";
  insert("tell", { from: "cli", text: "old open", at });
  insert("tell", { from: "cli", text: "old closed", at });
  insert("tell-done", { id: "tell-2", at });
  db.close();
  assert.match(box.status(beta), /✉ 1/);
  const [open, done] = box.json(beta, "tell", "list", "--history", "--json");
  assert.equal(open.state, "novo");
  assert.equal(done.state, "resolvido");
  assert.equal(done.readAt, at);
  assert.equal(done.resolvedBy, null);
  assert.equal(box.json(beta, "tell", "read", "tell-1", "--client", "claude").state, "lido");
  assert.doesNotMatch(box.status(beta), /✉/);
});

test("tell rejects invalid projects, flags, empty text and sensitive messages or notes", (t) => {
  const box = sandbox(t);
  const { alfa, beta } = box.dirs;
  assert.match(box.cli(alfa, "tell", "nada", "oi").stderr, /Unknown project: nada/);
  assert.notEqual(box.cli(alfa, "tell", "beta").status, 0);
  assert.match(box.cli(alfa, "tell", "beta", "password=fake-example-password").stderr, /sensitive/);
  assert.match(box.cli(alfa, "tell", "beta", "oi", "--to").stderr, /Invalid identifier/);
  const { id } = box.json(alfa, "tell", "beta", "oi", "--to", "claude");
  assert.match(box.cli(beta, "tell", "done", id, "--client", "claude", "--note", "password=fake-example-password").stderr, /sensitive/);
  assert.match(box.cli(beta, "tell", "read", id, "--note", "erro").stderr, /Unknown flag/);
  assert.match(box.status(beta), /✉ 1/);
});
