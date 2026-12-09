import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createWatch,
  formatWatchSignal,
  permissionHint,
  suggestPermissionArgs,
  WATCH_NO_WRITE_LIMIT,
} from "../bin/pool-watch.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

// ---------- linhas sintéticas ----------

const claudeToolUse = (name, input, id = `toolu_${Math.random().toString(16).slice(2, 8)}`) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, session_id: "s-claude" });
const claudeToolResult = (text, isError) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", is_error: isError, content: text }] } });
const codexCommand = (id, command, exitCode, output = "") => [
  JSON.stringify({ type: "item.started", item: { id, type: "command_execution", command, status: "in_progress" } }),
  JSON.stringify({ type: "item.completed", item: { id, type: "command_execution", command, aggregated_output: output, exit_code: exitCode, status: exitCode === 0 ? "completed" : "failed" } }),
];

function feed(watch, lines) {
  return lines.flatMap((line) => watch.line(line, 0));
}

// ---------- módulo puro ----------

test("Claude: permission warns on the first blocked tool, stops on the third in a row, and a success resets the streak", () => {
  const w = createWatch({ silenceSec: 0 });
  const denied = claudeToolResult("Claude requested permissions to write to /x, but you haven't granted it yet.", true);
  assert.deepEqual(feed(w, [denied]).map((s) => [s.level, s.reason]), [["warn", "permissao"]]);
  assert.deepEqual(feed(w, [claudeToolResult("ok", false)]), []);
  assert.deepEqual(feed(w, [denied]).map((s) => s.level), ["warn"]);
  assert.deepEqual(feed(w, [denied]), []);
  const stop = feed(w, [denied]);
  assert.deepEqual(stop.map((s) => [s.level, s.reason]), [["stop", "permissao"]]);
  assert.equal(w.stopped.reason, "permissao");
  // Erro comum (sem palavra de permissão) não conta.
  const other = createWatch({ silenceSec: 0 });
  assert.deepEqual(feed(other, [claudeToolResult("file not found", true)]), []);
  assert.equal(w.sessionId, null);
  assert.equal(createWatch().line(JSON.stringify({ type: "system", subtype: "init", session_id: "abc-1" })).length, 0);
});

test("Codex: failed commands with read-only or sandbox text count as permission; a failed apply_patch too", () => {
  const w = createWatch({ silenceSec: 0 });
  const signals = feed(w, [
    JSON.stringify({ type: "thread.started", thread_id: "th-9" }),
    ...codexCommand("i1", "bash -lc 'echo x > a.txt'", 1, "bash: a.txt: Read-only file system"),
    ...codexCommand("i2", "rg sandbox", 0, "found sandbox"),
    ...codexCommand("i3", "Set-Content a.txt x", 1, "Access to the path is denied."),
    ...codexCommand("i4", "Set-Content b.txt x", 1, "Access to the path is denied."),
  ]);
  assert.equal(w.sessionId, "th-9");
  // i2 terminou com 0: quebra a sequência; i3 reinicia o aviso e i4 é só a 2a seguida.
  assert.deepEqual(signals.map((s) => [s.level, s.reason]), [["warn", "permissao"], ["warn", "permissao"]]);
  const stop = feed(w, [
    JSON.stringify({ type: "item.completed", item: { id: "p1", type: "file_change", changes: [], status: "failed" } }),
  ]);
  assert.deepEqual(stop.map((s) => [s.level, s.reason]), [["stop", "permissao"]]);
});

test("No write: 15 tool calls in a row warn once, and Edit or apply_patch resets the count", () => {
  const w = createWatch({ silenceSec: 0 });
  const reads = (n, offset = 0) => Array.from({ length: n }, (_, i) => claudeToolUse("Read", { file_path: `f${i + offset}.md` }));
  assert.deepEqual(feed(w, reads(WATCH_NO_WRITE_LIMIT - 1)), []);
  const warn = feed(w, reads(1, 100));
  assert.deepEqual(warn.map((s) => [s.level, s.reason]), [["warn", "sem-escrita"]]);
  assert.deepEqual(feed(w, reads(5, 200)), [], "warns once per streak");
  feed(w, [claudeToolUse("Edit", { file_path: "a", old_string: "x", new_string: "y" })]);
  assert.deepEqual(feed(w, reads(WATCH_NO_WRITE_LIMIT - 1, 300)), []);

  const c = createWatch({ silenceSec: 0 });
  const cmds = (n, offset = 0) => Array.from({ length: n }, (_, i) => codexCommand(`c${i + offset}`, `cat f${i + offset}`, 0)).flat();
  assert.deepEqual(feed(c, cmds(WATCH_NO_WRITE_LIMIT - 1)), []);
  feed(c, codexCommand("ap", "apply_patch <<'EOF'\n*** Begin Patch", 0));
  assert.deepEqual(feed(c, cmds(WATCH_NO_WRITE_LIMIT - 1, 50)), []);
  assert.deepEqual(feed(c, cmds(1, 99)).map((s) => s.reason), ["sem-escrita"]);
});

test("Loop: the same tool call with the same input three times warns once, for Claude and Codex", () => {
  const w = createWatch({ silenceSec: 0 });
  const same = claudeToolUse("Grep", { pattern: "foo", path: "." });
  assert.deepEqual(feed(w, [same, claudeToolUse("Read", { file_path: "a" }), same]), []);
  // A ordem das chaves do input não muda a chamada.
  const reordered = claudeToolUse("Grep", { path: ".", pattern: "foo" });
  assert.deepEqual(feed(w, [reordered]).map((s) => [s.level, s.reason]), [["warn", "loop"]]);
  assert.deepEqual(feed(w, [same]), [], "loop warns once per call");

  const c = createWatch({ silenceSec: 0 });
  const signals = feed(c, [...codexCommand("a", "git status", 0), ...codexCommand("b", "git status", 0), ...codexCommand("c", "git status", 0)]);
  assert.deepEqual(signals.map((s) => s.reason), ["loop"]);
});

test("Silence: tick stops once after N seconds without lines, any line resets the clock", () => {
  const w = createWatch({ silenceSec: 10, nowMs: 0 });
  assert.deepEqual(w.tick(9_000), []);
  w.line("texto qualquer", 9_000);
  assert.deepEqual(w.tick(18_000), []);
  const stop = w.tick(19_000);
  assert.deepEqual(stop.map((s) => [s.level, s.reason]), [["stop", "silencio"]]);
  assert.deepEqual(w.tick(40_000), []);
  assert.match(formatWatchSignal(stop[0]), /^\[vigia\] parada silencio: nenhuma linha em 10 s$/);
});

test("Permission hint shows the command with the right write permission", () => {
  assert.deepEqual(suggestPermissionArgs("codex", ["exec", "-s", "read-only", "--json", "faça"]).args, ["exec", "-s", "workspace-write", "--json", "faça"]);
  assert.equal(suggestPermissionArgs("codex", ["exec", "--full-auto", "x"]).already, true);
  assert.deepEqual(
    suggestPermissionArgs("claude", ["-p", "--permission-mode", "default", "faça"]).args,
    ["-p", "--permission-mode", "acceptEdits", "faça"],
  );
  const hint = permissionHint("codex", ["exec", "--json", "faça isso"], { mission: "m1" });
  assert.match(hint, /pathos pool run codex --mission m1 -- exec -s workspace-write --json "faça isso"/);
});

// ---------- integração com CLI falso ----------

function createSandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-watch-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const memoryHome = join(base, "memory");
  const binDir = join(base, "fake-bin");
  const workDir = join(base, "work");
  for (const dir of [memoryHome, binDir, workDir]) mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memoryHome,
    PATHOS_POOL_CONFIG: join(base, "pool", "accounts.json"),
    PATHOS_POOL_STATE: join(base, "pool", "state.json"),
    LOCALAPPDATA: join(base, "appdata"),
    HOME: join(base, "home"),
    USERPROFILE: join(base, "home"),
  };
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "POOL_CONTA", "PATHOS_POOL_CODEX_BIN", "PATHOS_POOL_CLAUDE_BIN"]) delete env[key];
  const runCli = (args, extraEnv = {}) =>
    spawnSync(node, [...nodeArgs, cli, ...args], { cwd: workDir, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60_000 });
  const addAccount = (tool, name) => {
    const home = join(base, `${tool}-${name}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, tool === "codex" ? "auth.json" : ".credentials.json"), "x", "utf8");
    const res = runCli(["pool", "add", tool, name, "--home", home]);
    assert.equal(res.status, 0, res.stderr);
    return home;
  };
  const fakeCli = (tool, body, name = tool) => {
    const path = join(binDir, `fake-${name}.mjs`);
    writeFileSync(path, body, "utf8");
    return { [tool === "codex" ? "PATHOS_POOL_CODEX_BIN" : "PATHOS_POOL_CLAUDE_BIN"]: path };
  };
  const calls = (log) => (existsSync(log) ? readFileSync(log, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l)) : []);
  return { base, memoryHome, workDir, env, runCli, addAccount, fakeCli, calls };
}

test("pool run: a silent fake Claude is killed and resumed on the same session", (t) => {
  const box = createSandbox(t);
  box.addAccount("claude", "a");
  const log = join(box.base, "calls.jsonl");
  const binEnv = box.fakeCli("claude", `
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, pid: process.pid }) + "\\n");
if (argv.includes("--resume")) {
  console.log(JSON.stringify({ type: "result", subtype: "success", session_id: "sess-123" }));
  process.exit(0);
}
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-123" }));
setInterval(() => {}, 1000);
`);
  const started = Date.now();
  const res = box.runCli(["pool", "run", "claude", "--watch-silence", "0.5", "--", "-p", "trabalhe", "--output-format", "stream-json"], binEnv);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(Date.now() - started < 30_000);
  assert.match(res.stderr, /\[vigia\] parada silencio: nenhuma linha em \d+ s/);
  assert.match(res.stderr, /\[vigia\] retomando a sessão sess-123 \(1\/2\)/);
  const seen = box.calls(log);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].argv.slice(0, 3), ["-p", "--resume", "sess-123"]);
  assert.equal(seen[1].argv.at(-1), "A execução ficou parada; continue de onde parou.");
});

test("pool run: a silent fake that never recovers gives up with exit 124 after two resumes; --no-watch leaves it alone", (t) => {
  const box = createSandbox(t);
  box.addAccount("codex", "a");
  const log = join(box.base, "calls.jsonl");
  const binEnv = box.fakeCli("codex", `
import { appendFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv }) + "\\n");
console.log(JSON.stringify({ type: "thread.started", thread_id: "th-77" }));
if (process.env.FAKE_QUICK) process.exit(0);
setInterval(() => {}, 1000);
`);
  const res = box.runCli(["pool", "run", "codex", "--watch-silence", "0.3", "--", "exec", "--json", "x"], binEnv);
  assert.equal(res.status, 124, res.stderr);
  const seen = box.calls(log);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[1].argv.slice(0, 3), ["exec", "resume", "--json"]);
  assert.ok(seen[2].argv.includes("th-77"));
  assert.match(res.stderr, /desisto da retomada/);

  const off = box.runCli(["pool", "run", "codex", "--no-watch", "--watch-silence", "0.3", "--", "exec", "--json", "x"], { ...binEnv, FAKE_QUICK: "1" });
  assert.equal(off.status, 0, off.stderr);
  assert.doesNotMatch(off.stderr, /\[vigia\]/);
});

test("pool run: three blocked Codex commands stop the child with exit 77, a hint, and one inbox item per signal", async (t) => {
  const box = createSandbox(t);
  box.addAccount("codex", "a");
  const { startMission } = await import(pathToFileURL(fileURLToPath(new URL("../bin/mission.mjs", import.meta.url))).href);
  startMission({ id: "m-perm", workspace: box.workDir, agent: `codex:${process.pid}`, report: "r.md" }, { cwd: box.workDir, env: box.env });
  const lines = [
    JSON.stringify({ type: "thread.started", thread_id: "th-1" }),
    ...[1, 2, 3].flatMap((n) => codexCommand(`i${n}`, `bash -lc 'touch f${n}'`, 1, `touch: cannot touch 'f${n}': Read-only file system`)),
  ];
  const binEnv = box.fakeCli("codex", `
for (const line of ${JSON.stringify(lines)}) console.log(line);
setInterval(() => {}, 1000);
`);
  const args = ["pool", "run", "codex", "--mission", "m-perm", "--", "exec", "-s", "read-only", "--json", "edite"];
  for (let round = 0; round < 2; round += 1) {
    const res = box.runCli(args, binEnv);
    assert.equal(res.status, 77, res.stderr);
    assert.match(res.stderr, /\[vigia\] aviso permissao: bloqueio de permissão \(1\/3\): touch: cannot touch 'f1': Read-only file system/);
    assert.match(res.stderr, /\[vigia\] parada permissao: bloqueio de permissão 3 vezes seguidas/);
    assert.match(res.stderr, /pathos pool run codex --mission m-perm -- exec -s workspace-write --json edite/);
    assert.doesNotMatch(res.stderr, /retomada curta/, "a permission stop never resumes");
  }
  const inbox = box.runCli(["inbox", "list", "--json"]);
  assert.equal(inbox.status, 0, inbox.stderr);
  const titles = JSON.parse(inbox.stdout).items.map((item) => item.title).sort();
  assert.deepEqual(titles, ["[vigia] m-perm: permissao", "[vigia] m-perm: permissao (parada)"]);
});

test("pool run: a missing report triggers one short resume; a written report does not", (t) => {
  const box = createSandbox(t);
  box.addAccount("claude", "a");
  const log = join(box.base, "calls.jsonl");
  const report = join(box.workDir, "RELATORIO.md");
  const binEnv = box.fakeCli("claude", `
import { appendFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv }) + "\\n");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-rep" }));
if (argv.includes("--resume") || process.env.FAKE_WRITES) writeFileSync(${JSON.stringify(report)}, "feito " + Date.now(), "utf8");
console.log(JSON.stringify({ type: "result", subtype: "success", session_id: "sess-rep" }));
`);
  const res = box.runCli(["pool", "run", "claude", "--report", "RELATORIO.md", "--", "-p", "faça"], binEnv);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /\[vigia\] aviso relatorio: .*RELATORIO\.md não existe; retomada curta para gravar/);
  let seen = box.calls(log);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1].argv.slice(0, 3), ["-p", "--resume", "sess-rep"]);
  assert.match(seen[1].argv.at(-1), /^Grave agora o relatório em .*RELATORIO\.md com o que foi feito, os números e o que falta\.$/);
  assert.ok(existsSync(report));

  // Relatório já existe e o filho não muda: uma retomada só, e o pool avisa se continuar igual.
  rmSync(log);
  const stale = box.fakeCli("claude", `
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-rep" }));
`, "claude-stale");
  const again = box.runCli(["pool", "run", "claude", "--report", "RELATORIO.md", "--", "-p", "faça"], stale);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stderr, /não mudou; retomada curta/);
  assert.match(again.stderr, /\[vigia\] relatório ainda inalterado em .*RELATORIO\.md/);
  assert.equal(box.calls(log).length, 2);

  rmSync(log);
  const fine = box.runCli(["pool", "run", "claude", "--report", "RELATORIO.md", "--", "-p", "faça"], { ...binEnv, FAKE_WRITES: "1" });
  assert.equal(fine.status, 0, fine.stderr);
  assert.doesNotMatch(fine.stderr, /\[vigia\]/);
  seen = box.calls(log);
  assert.equal(seen.length, 1);
});

test("pool run: with --mission the report path comes from the mission", async (t) => {
  const box = createSandbox(t);
  box.addAccount("claude", "a");
  const { startMission } = await import(pathToFileURL(fileURLToPath(new URL("../bin/mission.mjs", import.meta.url))).href);
  startMission({ id: "m-rep", workspace: box.workDir, agent: `codex:${process.pid}`, report: ".agent/R.md" }, { cwd: box.workDir, env: box.env });
  const log = join(box.base, "calls.jsonl");
  const binEnv = box.fakeCli("claude", `
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-m" }));
`);
  const res = box.runCli(["pool", "run", "claude", "--mission", "m-rep", "--", "-p", "faça"], binEnv);
  assert.equal(res.status, 0, res.stderr);
  const seen = box.calls(log);
  assert.equal(seen.length, 2, res.stderr);
  assert.ok(seen[1].argv.at(-1).includes(join(box.workDir, ".agent", "R.md")), seen[1].argv.at(-1));
});
