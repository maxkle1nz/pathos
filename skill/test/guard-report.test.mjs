// Guard notice to the delegator: commands are read from agent logs and classified; nothing is run.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { collectAgentCommands, extractAgentCommands, guardInboxTitle, guardWarnings, reportGuardWarnings } from "../bin/guard-report.mjs";
import { noticeGuardWarnings } from "../bin/pool.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const ELSEWHERE = join(parse(process.cwd()).root, "pathos-guard-report-elsewhere");

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-report-"));
  const repo = join(base, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "home"), PATHOS_GUARD_CACHE: "0" };
  return { base, repo, env };
}

const codexLine = (command) => JSON.stringify({ type: "item.started", item: { id: "i", type: "command_execution", command } });
const claudeLine = (name, command) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x" }, { type: "tool_use", name, input: { command } }] } });

test("commands are read from Codex --json and Claude stream-json/transcript lines", () => {
  assert.deepEqual(extractAgentCommands(codexLine("ls")), ["ls"]);
  assert.deepEqual(extractAgentCommands(claudeLine("Bash", "rm -rf x")), ["rm -rf x"]);
  assert.deepEqual(extractAgentCommands(claudeLine("PowerShell", "Stop-Process -Name a")), ["Stop-Process -Name a"]);
  assert.deepEqual(extractAgentCommands(claudeLine("Read", "nope")), []);
  assert.deepEqual(extractAgentCommands("plain text rm -rf /"), []);
  assert.deepEqual(extractAgentCommands("{broken"), []);
  const text = [codexLine("ls"), codexLine("ls"), "noise", claudeLine("Bash", "pwd")].join("\n");
  assert.deepEqual(collectAgentCommands(text), ["ls", "pwd"]);
});

test("only high warnings are reported, with rule, agent, folder and command in the title", async (t) => {
  const sb = sandbox(t);
  const commands = ["ls -la", "rm -rf build/out", `git worktree remove --force ${JSON.stringify(ELSEWHERE)}`, "taskkill /IM node.exe /F"];
  const warnings = guardWarnings(commands, { cwd: sb.repo, env: sb.env });
  assert.deepEqual(warnings.map((w) => w.rule), ["outside-worktree", "kill-broad"]);
  const added = [];
  const items = await reportGuardWarnings(warnings, { agent: "codex/b", cwd: sb.repo, addItem: (o) => { added.push(o); return { item: { id: `inb-${added.length}` } }; } });
  assert.deepEqual(items.map((i) => i.id), ["inb-1", "inb-2"]);
  assert.equal(added[0].kind, "review");
  assert.equal(added[0].from, "codex/b");
  assert.match(added[0].title, /^guarda \[outside-worktree\] codex\/b em repo: git worktree remove --force/);
  assert.ok(added.every((o) => o.title.length <= 200));
  assert.ok(guardInboxTitle({ rule: "r", agent: "a", cwd: sb.repo, command: "x".repeat(500) }).length <= 200);
});

test("a title the inbox refuses keeps the notice without the command", async () => {
  const titles = [];
  const items = await reportGuardWarnings([{ rule: "kill-broad", command: "taskkill /IM x" }], {
    agent: "a", cwd: "/w", addItem: (o) => { titles.push(o.title); if (titles.length === 1) throw new Error("sensitive"); return { item: { id: "inb-9" } }; },
  });
  assert.equal(items[0].id, "inb-9");
  assert.match(titles[1], /comando omitido/);
});

test("the pool notice never throws and stays quiet without warnings", async (t) => {
  const sb = sandbox(t);
  const err = [];
  const stderr = { write: (s) => err.push(s) };
  assert.deepEqual(await noticeGuardWarnings(["ls"], () => { throw new Error("no"); }, { cwd: sb.repo, agent: "a", env: sb.env, stderr }), []);
  assert.equal(err.length, 0);
  assert.deepEqual(await noticeGuardWarnings(["taskkill /IM x"], () => { throw new Error("inbox down"); }, { cwd: sb.repo, agent: "a", env: sb.env, stderr }), []);
  assert.match(err.join(""), /aviso ao inbox falhou: inbox down/);
});

test("pathos guard report --log files the warnings in the inbox (dry-run writes nothing)", (t) => {
  const sb = sandbox(t);
  const log = join(sb.base, "agent.jsonl");
  writeFileSync(log, [codexLine("ls"), codexLine(`git worktree remove --force ${JSON.stringify(ELSEWHERE)}`)].join("\n"));
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  const dry = run(["guard", "report", "--log", log, "--dry-run", "--json"]);
  assert.equal(dry.status, 0, dry.stderr);
  const parsed = JSON.parse(dry.stdout);
  assert.equal(parsed.commands, 2);
  assert.deepEqual(parsed.warnings.map((w) => w.rule), ["outside-worktree"]);
  assert.deepEqual(parsed.inbox, []);
  const real = run(["guard", "report", "--log", log, "--agent", "codex/b", "--project", "guarda-teste"]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /1 avisos altos, 1 no inbox/);
  const list = JSON.parse(run(["inbox", "list", "--project", "guarda-teste", "--json"]).stdout);
  assert.equal(list.items.length, 1);
  assert.match(list.items[0].title, /^guarda \[outside-worktree\] codex\/b em repo:/);
});
