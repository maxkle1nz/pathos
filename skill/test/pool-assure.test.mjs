import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BLIND_MESSAGE, createWatch, expectsJsonStream, formatWatchSignal, WATCH_BLIND_LINES } from "../bin/pool-watch.mjs";
import { saveQuota } from "../bin/usage-quota.mjs";

const CLI = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const CLAUDE_MODEL = "claude-opus-5-5";
const BLIND_LINE = `[vigia] aviso formato-desconhecido: ${BLIND_MESSAGE}`;

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

// Fake claude: --version, and -p printing a stream-json run; FAKE_FORMAT=changed prints an unknown format.
const FAKE_CLAUDE = `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const home = process.env.CLAUDE_CONFIG_DIR ?? "";
if (process.env.FAKE_CALLS) appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ home, argv }) + "\\n");
if (argv[0] === "--version") { console.log(process.env.FAKE_VERSION || "9.9.9 (Claude Code)"); process.exit(0); }
const sid = process.env.FAKE_SESSION || "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
const reset = Number(process.env.FAKE_RESET || Math.floor(Date.now() / 1000) + 3600);
const out = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
if (process.env.FAKE_FORMAT === "changed") {
  for (let i = 0; i < Number(process.env.FAKE_LINES || 60); i += 1) out({ kind: "message", seq: i, session: sid });
  process.exit(0);
}
const dir = join(home, "projects", "work");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, sid + ".jsonl"), JSON.stringify({ type: "assistant", sessionId: sid, timestamp: new Date().toISOString(),
  message: { id: "m1", model: "${CLAUDE_MODEL}", usage: { input_tokens: 1000, output_tokens: 234 } } }) + "\\n");
out({ type: "system", subtype: "init", session_id: sid });
out({ type: "rate_limit_event", session_id: sid, rate_limit_info: { unifiedWindows: { five_hour: { utilization: Number(process.env.FAKE_UTIL || 0.3), resetsAt: reset } } } });
out({ type: "assistant", session_id: sid, message: { model: "${CLAUDE_MODEL}", content: [{ type: "text", text: "ok" }] } });
out({ type: "result", subtype: "success", session_id: sid, total_cost_usd: 0.0425,
  usage: { input_tokens: 10, cache_read_input_tokens: 2000, cache_creation_input_tokens: 300, output_tokens: 40 } });
`;

// Fake codex: --version, and exec --json writing a rollout with rate limits; FAKE_FORMAT=changed renames the events.
const FAKE_CODEX = `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
const home = process.env.CODEX_HOME ?? "";
if (process.env.FAKE_CALLS) appendFileSync(process.env.FAKE_CALLS, JSON.stringify({ home, argv }) + "\\n");
if (argv[0] === "--version") { console.log(process.env.FAKE_CODEX_VERSION || "codex-cli 1.2.3"); process.exit(0); }
const sid = "cccccccc-1111-4222-8333-dddddddddddd";
const dir = join(home, "sessions", "2026", "12", "09");
mkdirSync(dir, { recursive: true });
const now = new Date().toISOString();
writeFileSync(join(dir, "rollout-" + sid + ".jsonl"), [
  { timestamp: now, type: "session_meta", payload: { id: sid, cwd: "." } },
  { timestamp: now, type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5, total_tokens: 55 } },
    rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 3600 } } } },
].map((row) => JSON.stringify(row)).join("\\n") + "\\n");
const out = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
if (process.env.FAKE_FORMAT === "changed") {
  out({ type: "thread.begin", id: sid });
  out({ type: "turn.done", tokens: { input: 50, output: 5 } });
  process.exit(0);
}
out({ type: "thread.started", thread_id: sid });
out({ type: "turn.started" });
out({ type: "item.completed", item: { id: "i1", type: "agent_message", text: "ok" } });
out({ type: "turn.completed", usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5 } });
`;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "pathos-assure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, "memory"), PATHOS_POOL_CONFIG: join(root, "pool", "accounts.json"),
    PATHOS_POOL_STATE: join(root, "pool", "state.json"), PATHOS_USAGE_RATES: join(root, "rates.json"),
    CODEX_HOME: join(root, "codex-a"), CLAUDE_CONFIG_DIR: join(root, "claude-a"),
    PATHOS_POOL_CLAUDE_BIN: join(root, "bin", "fake-claude.mjs"), PATHOS_POOL_CODEX_BIN: join(root, "bin", "fake-codex.mjs"),
    FAKE_CALLS: join(root, "calls.jsonl"),
  };
  for (const key of ["POOL_CONTA", "FAKE_FORMAT", "FAKE_VERSION", "FAKE_CODEX_VERSION", "FAKE_SESSION", "FAKE_UTIL", "FAKE_RESET"]) delete env[key];
  write(env.PATHOS_POOL_CLAUDE_BIN, FAKE_CLAUDE);
  write(env.PATHOS_POOL_CODEX_BIN, FAKE_CODEX);
  const accounts = { schema: "pathos-pool-accounts-v1", codex: [], claude: [] };
  const account = (client, name, properties = {}, { logged = true } = {}) => {
    const home = join(root, `${client}-${name}`);
    mkdirSync(home, { recursive: true });
    if (logged) write(join(home, client === "codex" ? "auth.json" : ".credentials.json"), "");
    accounts[client].push({ name, home, ...properties });
    write(env.PATHOS_POOL_CONFIG, JSON.stringify(accounts));
    return home;
  };
  const run = (args, extra = {}) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
    cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 60_000,
  });
  const json = (args, extra) => {
    const res = run([...args, "--json"], extra);
    assert.equal(res.status, 0, res.stderr);
    return { ...JSON.parse(res.stdout), stderr: res.stderr };
  };
  const calls = () => existsSync(env.FAKE_CALLS)
    ? readFileSync(env.FAKE_CALLS, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const inbox = () => JSON.parse(run(["inbox", "list", "--json"]).stdout).items;
  return { root, cwd, env, account, run, json, calls, inbox };
}

test("mission done reads tokens in the pool account that ran, not the registering shell's home", (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  const homeB = f.account("claude", "b");
  const reset = Math.floor(Date.now() / 1000) + 3600;
  saveQuota("claude", { five_hour: { usedPercent: 20, windowMinutes: 300, resetsAt: reset, observedAt: Math.floor(Date.now() / 1000) } },
    { ...f.env, CLAUDE_CONFIG_DIR: homeB });

  // Registered from the delegator's shell (account a), then run by the pool on b.
  const start = f.json(["mission", "start", "--id", "pooled", "--workspace", ".", "--agent", `claude:${process.pid}`, "--report", "pooled.md"]).mission;
  assert.equal(start.account.name, "a");
  const ran = f.run(["pool", "run", "claude", "--account", "b", "--mission", "pooled", "--no-watch", "--", "-p", "go"],
    { FAKE_RESET: String(reset), FAKE_UTIL: "0.35" });
  assert.equal(ran.status, 0, ran.stderr);
  const active = JSON.parse(readFileSync(join(f.env.PATHOS_MEMORY_HOME, "missions", "pooled.json"), "utf8"));
  assert.equal(active.poolRun.account.name, "b");
  assert.equal(active.poolRun.sessionId, "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb");
  assert.equal(active.account.name, "b", "the quota baseline moves to the account that runs");
  assert.equal(active.registeredAccount.name, "a");

  write(join(f.cwd, "pooled.md"), "done\n");
  const done = f.json(["mission", "done", "pooled"]);
  assert.equal(done.mission.usageStatus, "measured");
  assert.equal(done.mission.usage.source, "telemetry");
  assert.equal(done.mission.usage.totalTokens, 1234);
  assert.ok(done.mission.usage.root.startsWith(homeB), done.mission.usage.root);
  assert.equal(done.mission.quotaDelta.primary, 15);
  assert.equal(done.mission.measurementIncomplete, undefined);
  assert.doesNotMatch(done.stderr, /medicao incompleta/);
});

test("a stream-json mission log is the usage source, with session_id, usage and total_cost_usd", (t) => {
  const f = fixture(t);
  const homeB = f.account("claude", "b");
  const log = join(f.cwd, "child.jsonl");
  const res = spawnSync(process.execPath, [f.env.PATHOS_POOL_CLAUDE_BIN, "-p", "go"], {
    env: { ...f.env, CLAUDE_CONFIG_DIR: homeB, FAKE_SESSION: "eeeeeeee-1111-4222-8333-ffffffffffff" }, encoding: "utf8",
  });
  write(log, res.stdout);
  f.json(["mission", "start", "--id", "streamed", "--workspace", ".", "--agent", `claude:${log}`, "--report", "s.md", "--account", "b"]);
  write(join(f.cwd, "s.md"), "done\n");
  const { mission } = f.json(["mission", "done", "streamed"]);
  assert.equal(mission.usage.source, "stream-json");
  assert.equal(mission.sessionId, "eeeeeeee-1111-4222-8333-ffffffffffff");
  assert.equal(mission.usage.totalTokens, 2350);
  assert.equal(mission.usage.cacheReadTokens, 2000);
  assert.equal(mission.usage.costUsd, 0.0425);
  assert.equal(mission.usage.costStatus, "reported");
  assert.equal(mission.usage.model, CLAUDE_MODEL);
});

test("a Codex session found only in another pool account's home is still measured", (t) => {
  const f = fixture(t);
  f.account("codex", "a");
  const homeB = f.account("codex", "b");
  const run = spawnSync(process.execPath, [f.env.PATHOS_POOL_CODEX_BIN, "exec", "--json", "go"], {
    env: { ...f.env, CODEX_HOME: homeB }, encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  f.json(["mission", "start", "--id", "cx", "--workspace", ".", "--agent", `codex:${process.pid}`, "--report", "cx.md",
    "--session", "cccccccc-1111-4222-8333-dddddddddddd"]);
  write(join(f.cwd, "cx.md"), "done\n");
  const { mission } = f.json(["mission", "done", "cx"]);
  assert.equal(mission.usage.source, "telemetry");
  assert.equal(mission.usage.totalTokens, 55);
  assert.ok(mission.usage.root.startsWith(homeB));
});

test("an empty measurement warns on stderr and opens one review item in the inbox", (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  for (let round = 0; round < 2; round += 1) {
    f.json(["mission", "start", "--id", "blind", "--workspace", ".", "--agent", `claude:${process.pid}`, "--report", "b.md"]);
    write(join(f.cwd, "b.md"), `round ${round}\n`);
    const done = f.json(["mission", "done", "blind"]);
    assert.match(done.stderr, /PATHOS warning: medicao incompleta \(usage, quotaDelta\)/);
    assert.deepEqual(done.mission.measurementIncomplete, ["usage", "quotaDelta"]);
  }
  const items = f.inbox().filter((item) => item.title.startsWith("[medicao] blind"));
  assert.equal(items.length, 1, "no duplicate while the first item is open");
  assert.equal(items[0].kind, "review");
  assert.match(items[0].title, /medicao incompleta \(usage, quotaDelta\) conta claude\/a/);
});

test("the watcher warns once when 50 stream lines carry no known event", () => {
  const watch = createWatch({ silenceSec: 0, nowMs: 0 });
  const unknown = JSON.stringify({ kind: "message" });
  for (let i = 1; i < WATCH_BLIND_LINES; i += 1) assert.deepEqual(watch.line(unknown, i), []);
  const signals = watch.line("plain text", WATCH_BLIND_LINES);
  assert.equal(signals.length, 1);
  assert.equal(formatWatchSignal(signals[0]), BLIND_LINE);
  for (let i = 0; i < 120; i += 1) assert.deepEqual(watch.line(unknown, 100 + i), []);

  const healthy = createWatch({ silenceSec: 0, nowMs: 0 });
  for (let i = 0; i < 200; i += 1) {
    const line = i % 40 === 0 ? JSON.stringify({ type: "assistant", message: { content: [] } }) : unknown;
    assert.deepEqual(healthy.line(line, i), [], `line ${i}`);
  }
  const off = createWatch({ silenceSec: 0, nowMs: 0, blindLines: 0 });
  for (let i = 0; i < 200; i += 1) assert.deepEqual(off.line("text", i), []);

  assert.equal(expectsJsonStream("claude", ["-p", "x", "--output-format", "stream-json"]), true);
  assert.equal(expectsJsonStream("claude", ["-p", "x", "--output-format=text"]), false);
  assert.equal(expectsJsonStream("claude", ["-p", "x"]), false);
  assert.equal(expectsJsonStream("codex", ["exec", "--json", "x"]), true);
  assert.equal(expectsJsonStream("codex", ["exec", "x"]), false);
});

test("pool run with --mission reports a blind watcher on stderr and in the inbox", (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  f.json(["mission", "start", "--id", "fmt", "--workspace", ".", "--agent", `claude:${process.pid}`, "--report", "fmt.md"]);
  const res = f.run(["pool", "run", "claude", "--mission", "fmt", "--profile", "completo", "--",
    "-p", "go", "--output-format", "stream-json", "--verbose"], { FAKE_FORMAT: "changed", FAKE_LINES: "80" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr.split(BLIND_LINE).length - 1, 1, res.stderr);
  const items = f.inbox().filter((item) => item.title === "[vigia] fmt: formato-desconhecido");
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "review");

  const text = f.run(["pool", "run", "claude", "--profile", "completo", "--", "-p", "go"], { FAKE_FORMAT: "changed", FAKE_LINES: "80" });
  assert.doesNotMatch(text.stderr, /formato-desconhecido/, "plain text output is not a blind watcher");
});

test("pool doctor checks config, login, rules and versions without spending a request", (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  f.account("claude", "c", { manual: true });
  f.account("claude", "d", {}, { logged: false });
  f.account("codex", "a", { agentOnly: true });
  const res = f.run(["pool", "doctor", "--json"]);
  assert.equal(res.status, 1, "a missing login fails the doctor");
  const report = JSON.parse(res.stdout);
  const by = Object.fromEntries(report.checks.map((item) => [item.target, item]));
  assert.equal(by.config.status, "ok");
  assert.equal(by.regras.status, "falha");
  assert.match(by.regras.reason, /pathos pool rules init/);
  assert.equal(by.claude.reason, "9.9.9 (Claude Code)");
  assert.equal(by.codex.reason, "codex-cli 1.2.3");
  assert.equal(by["claude/a"].status, "ok");
  assert.equal(by["claude/c"].status, "pulada");
  assert.equal(by["claude/d"].status, "falha");
  assert.deepEqual(f.calls().map((call) => call.argv), [["--version"], ["--version"]], "no task runs without --live");
  const versions = JSON.parse(readFileSync(join(f.root, "pool", "cli-versions.json"), "utf8"));
  assert.equal(versions.claude.version, "9.9.9 (Claude Code)");
  const titles = f.inbox().map((item) => item.title);
  assert.ok(titles.some((title) => title.startsWith("[doctor] claude/d: sem login")), titles.join("\n"));

  const text = f.run(["pool", "doctor"]).stdout;
  assert.match(text, /^ok\s+claude\/a\s+login ok$/m);
  assert.match(text, /^pulada\s+claude\/c\s+manual/m);
  assert.match(text, /doctor: \d+ ok, 2 falha, 1 pulada/);
  assert.equal(f.inbox().filter((item) => item.title.startsWith("[doctor] claude/d")).length, 1, "no duplicate items");
});

test("pool doctor --live runs the smallest task on eligible accounts and catches a changed format", (t) => {
  const f = fixture(t);
  const homeA = f.account("claude", "a");
  const homeApi = f.account("claude", "api", { paid: true });
  const homeManual = f.account("claude", "terceiro", { manual: true });
  const homeTired = f.account("claude", "cansada");
  f.account("codex", "a", { models: ["gpt-5.4", "gpt-6-luna"] });
  saveQuota("claude", { five_hour: { usedPercent: 100, windowMinutes: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600,
    observedAt: Math.floor(Date.now() / 1000) } }, { ...f.env, CLAUDE_CONFIG_DIR: homeTired });

  const good = f.json(["pool", "doctor", "--live"]);
  const by = Object.fromEntries(good.checks.map((item) => [item.target, item]));
  assert.equal(good.ok, true, JSON.stringify(good.checks, null, 2));
  assert.equal(by["claude/a"].status, "ok");
  assert.match(by["claude/a"].reason, /cota gravada/);
  assert.equal(by["claude/api"].status, "pulada");
  assert.match(by["claude/api"].reason, /--include-paid/);
  assert.equal(by["claude/terceiro"].status, "pulada");
  assert.equal(by["claude/cansada"].status, "pulada");
  assert.equal(by["codex/a"].status, "ok");
  const tasks = f.calls().filter((call) => call.argv[0] !== "--version");
  assert.deepEqual(tasks.map((call) => call.home).sort(), [homeA, join(f.root, "codex-a")].sort());
  const claudeTask = tasks.find((call) => call.home === homeA);
  const codexTask = tasks.find((call) => call.home !== homeA);
  assert.deepEqual(claudeTask.argv, ["-p", "responda so: ok", "--model", "haiku", "--output-format", "stream-json", "--verbose"]);
  assert.deepEqual(codexTask.argv.slice(0, 4), ["exec", "-m", "gpt-6-luna", "--json"]);
  assert.ok(!f.calls().some((call) => call.home === homeManual), "the manual account is never touched");

  rmSync(f.env.FAKE_CALLS);
  const paid = f.json(["pool", "doctor", "--live", "--include-paid"]);
  assert.equal(paid.checks.find((item) => item.target === "claude/api").status, "ok");
  assert.ok(f.calls().some((call) => call.home === homeApi));

  if (process.env.PATHOS_ASSURE_EVIDENCE === "1") t.diagnostic(f.run(["pool", "doctor", "--live"]).stdout);
  const changed = f.run(["pool", "doctor", "--live"], { FAKE_FORMAT: "changed", FAKE_LINES: "3" });
  assert.equal(changed.status, 1);
  if (process.env.PATHOS_ASSURE_EVIDENCE === "1") t.diagnostic(changed.stdout);
  assert.match(changed.stdout, /^falha\s+claude\/a\s+formato mudou: faltou rate_limit_event e result com usage/m);
  assert.match(changed.stdout, /^falha\s+codex\/a\s+formato mudou: faltou turn.completed com usage/m);
  const titles = f.inbox().filter((item) => item.title.startsWith("[doctor]"));
  assert.equal(titles.length, 2);
  assert.ok(titles.every((item) => item.kind === "review"));
});

test("a CLI version that changed since the doctor makes the next pool run ask for doctor --live", (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  const quiet = f.run(["pool", "run", "claude", "--no-watch", "--", "-p", "go"]);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.doesNotMatch(quiet.stderr, /doctor/);
  assert.ok(!f.calls().some((call) => call.argv[0] === "--version"), "no version probe before the doctor recorded one");

  f.run(["pool", "doctor"]);
  const same = f.run(["pool", "run", "claude", "--no-watch", "--", "-p", "go"]);
  assert.doesNotMatch(same.stderr, /doctor --live/);
  const moved = f.run(["pool", "run", "claude", "--no-watch", "--", "-p", "go"], { FAKE_VERSION: "10.0.0 (Claude Code)" });
  assert.equal(moved.status, 0, moved.stderr);
  assert.match(moved.stderr, /versão do claude mudou \(9\.9\.9 \(Claude Code\) -> 10\.0\.0 \(Claude Code\)\); rode pathos pool doctor --live/);
});
