import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { permissionHint } from "../bin/pool-watch.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hookBin = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const model = "gpt-6.2-sol";
const sessionId = "00000000-0000-4000-8000-000000000001";
const future = Math.floor(Date.now() / 1000) + 3600;

// The pool refuses Codex on Windows without the UAC flag; these tests use a fake CLI, so pass it there.
const withUac = (args) => process.platform === "win32" && args[0] === "pool" && args[1] === "run" && args[2] === "codex"
  ? [...args.slice(0, 3), "--allow-windows-uac", ...args.slice(3)] : args;

function sandbox(t) {
  const temp = mkdtempSync(join(tmpdir(), "pathos-pool-registro-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const memoryHome = join(temp, "memory");
  const workspace = join(temp, "workspace");
  const fixtureBin = join(temp, "child.mjs");
  const poolConfig = join(temp, "pool.json");
  mkdirSync(workspace);
  const missions = join(memoryHome, "missions");
  const archive = join(missions, "archive");

  function codexAccount(name, used, flags = {}) {
    const { expired = false, ...rest } = flags;
    const home = join(temp, "codex-" + name);
    mkdirSync(join(home, "sessions"), { recursive: true });
    writeFileSync(join(home, "auth.json"), "{}");
    writeFileSync(join(home, "sessions", "rollout-quota.jsonl"), JSON.stringify({
      type: "event_msg", payload: { type: "token_count", rate_limits: {
        primary: { used_percent: used, window_minutes: 300, resets_at: expired ? 1 : future },
      } },
    }) + "\n");
    return { name, home, ...rest };
  }
  const codex = [
    codexAccount("a", 59),
    codexAccount("b", 12, { models: [model] }),
    codexAccount("stale", 1, { expired: true }),
    codexAccount("reserve", 2, { reserve: true }),
    codexAccount("manual", 3, { manual: true }),
  ];
  const claudeHome = join(temp, "claude-fixture");
  mkdirSync(claudeHome);
  writeFileSync(join(claudeHome, ".credentials.json"), "{}");
  writeFileSync(poolConfig, JSON.stringify({ codex, claude: [{ name: "fixture", home: claudeHome }] }));

  writeFileSync(fixtureBin, `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
const args = process.argv.slice(2);
if (args.includes("--output-last-message")) writeFileSync(args[args.indexOf("--output-last-message") + 1], "fixture report");
if (args.includes("--version")) { console.log("fixture 1.0"); process.exit(0); }
const mission = process.env.PATHOS_MISSION ?? null;
const activePath = mission && join(${JSON.stringify(missions)}, mission + ".json");
for (let i = 0; activePath && !existsSync(activePath) && i < 100; i++) await setTimeout(10);
const active = activePath && existsSync(activePath) ? JSON.parse(readFileSync(activePath, "utf8")) : null;
const session = ${JSON.stringify(sessionId)};
console.log(JSON.stringify({ pid: process.pid, activePid: active?.agent.pid ?? null, mission }));
if (args.some((a) => a.startsWith("claude-fixture"))) {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
  if (args.some((a) => a.startsWith("early-fixture"))) {
    // The session must reach the mission while the child is still running.
    let seen = null;
    for (let i = 0; !seen && i < 250; i++) {
      await setTimeout(20);
      try { seen = JSON.parse(readFileSync(activePath, "utf8")).poolRun?.sessionId ?? null; } catch {}
    }
    if (seen !== session) process.exit(9);
  }
  process.stdout.write(JSON.stringify({
    type: "result", session_id: session, total_cost_usd: 0.01,
    usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 10 },
    modelUsage: { "claude-sonnet-4-6": {} },
  }));
} else {
  const quotaPath = join(process.env.CODEX_HOME, "sessions", "rollout-quota.jsonl");
  const quota = JSON.parse(readFileSync(quotaPath, "utf8").trim().split("\\n").at(-1));
  quota.payload.rate_limits.primary.used_percent += 3;
  appendFileSync(quotaPath, JSON.stringify(quota) + "\\n");
  console.log(JSON.stringify({ type: "thread.started", thread_id: session }));
  process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 200 } }));
}
if (args.some((a) => a.startsWith("fail-fixture"))) process.exitCode = 7;
`);

  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memoryHome,
    PATHOS_POOL_CONFIG: poolConfig,
    PATHOS_POOL_STATE: join(temp, "pool-state.json"),
    PATHOS_POOL_CODEX_BIN: fixtureBin,
    PATHOS_POOL_CLAUDE_BIN: fixtureBin,
    PATHOS_MISSION: "inherited-mission",
    LOCALAPPDATA: join(temp, "localappdata"),
    CEREBRAS_API_KEY: "",
    PATHOS_CEREBRAS_MOCK: "",
    PATHOS_USAGE_RATES: join(temp, "no-rates-override.json"),
    POOL_CONTA: "",
  };
  const run = (args) => execFileSync(process.execPath, [cli, ...args], { env, encoding: "utf8", timeout: 20_000 });
  function runPool(tool, flags, args, status = 0) {
    const result = spawnSync(process.execPath, [cli, ...withUac(["pool", "run", tool, "--account", tool === "codex" ? "b" : "fixture", ...flags, "--", ...args])], {
      cwd: workspace, env, encoding: "utf8", timeout: 20_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, status, result.stderr);
    const announced = [...result.stderr.matchAll(/^\[missao\] (\S+) registrada automaticamente$/gm)].map((m) => m[1]);
    return { announced, child: JSON.parse(result.stdout.split("\n")[0]), stderr: result.stderr };
  }
  const readArchived = (id) => JSON.parse(readFileSync(join(archive, id + ".json"), "utf8"));
  return { temp, workspace, env, missions, archive, run, runPool, readArchived, args: ["exec", "--json", "-m", model, "-C", workspace] };
}

test("pool run registers and archives a measured mission by itself", (t) => {
  const s = sandbox(t);
  const auto = s.runPool("codex", [], [...s.args, "auto-fixture"]);
  assert.deepEqual(auto.announced, [auto.child.mission]);
  const archived = s.readArchived(auto.child.mission);
  assert.equal(archived.finalState, "DONE");
  assert.equal(archived.exitCode, 0);
  assert.equal(archived.workspace, s.workspace);
  assert.equal(archived.agent.pid, auto.child.pid);
  assert.equal(auto.child.activePid, auto.child.pid);
  assert.equal(archived.account.name, "b");
  assert.equal(archived.model, model);
  assert.equal(archived.sessionId, sessionId);
  assert.equal(archived.usage.totalTokens, 1200);
  assert.equal(archived.usage.costUsd, 0.00305);
  assert.equal(archived.quotaDelta.primary, 3);
  assert.ok(!existsSync(join(s.missions, archived.id + ".json")));
  const history = JSON.parse(s.run(["mission", "plan", "--history", "--json"]));
  assert.equal(history.observed.find((entry) => entry.id === archived.id)?.tokens, 1200);
});

test("pool run --no-mission skips the registration and drops the inherited mission", (t) => {
  const s = sandbox(t);
  const r = s.runPool("codex", ["--no-mission"], [...s.args, "opt-out-fixture"]);
  assert.deepEqual(r.announced, []);
  assert.equal(r.child.mission, null);
  assert.ok(!existsSync(s.archive) || readdirSync(s.archive).length === 0);
});

test("pool run rejects --mission together with --no-mission", (t) => {
  const s = sandbox(t);
  const result = spawnSync(process.execPath, [cli, ...withUac(["pool", "run", "codex", "--mission", "x", "--no-mission", "--", "exec"])], {
    cwd: s.workspace, env: s.env, encoding: "utf8", timeout: 20_000,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--mission ou --no-mission/);
});

test("a non-zero exit archives the automatic mission as DEAD with the exit code", (t) => {
  const s = sandbox(t);
  const failed = s.runPool("codex", [], [...s.args, "fail-fixture"], 7);
  assert.deepEqual(failed.announced, [failed.child.mission]);
  const dead = s.readArchived(failed.child.mission);
  assert.equal(dead.finalState, "DEAD");
  assert.equal(dead.exitCode, 7);
  assert.match(dead.finalReason, /código 7/);
});

test("an explicit --mission is linked but not registered nor archived by the pool", (t) => {
  const s = sandbox(t);
  s.run(["mission", "start", "--id", "explicit", "--workspace", s.workspace, "--report", join(s.workspace, "report.md"),
    "--agent", "codex:" + process.pid, "--account", "b", "--model", model]);
  const r = s.runPool("codex", ["--mission", "explicit", "--no-watch"], [...s.args, "explicit-fixture"]);
  assert.deepEqual(r.announced, []);
  assert.equal(r.child.mission, "explicit");
  const active = JSON.parse(readFileSync(join(s.missions, "explicit.json"), "utf8"));
  assert.equal(active.poolRun.account.name, "b");
  assert.equal(active.poolRun.sessionId, sessionId);
  assert.ok(!existsSync(join(s.archive, "explicit.json")));
});

test("an explicit --mission learns the session while the child still runs", (t) => {
  const s = sandbox(t);
  s.run(["mission", "start", "--id", "early", "--workspace", s.workspace, "--report", join(s.workspace, "report.md"),
    "--agent", "claude:" + join(s.workspace, "early.jsonl"), "--account", "fixture"]);
  const r = s.runPool("claude", ["--mission", "early", "--no-watch"],
    ["-p", "--output-format", "stream-json", "--verbose", "claude-fixture", "early-fixture"]);
  assert.equal(r.child.mission, "early");
  const active = JSON.parse(readFileSync(join(s.missions, "early.json"), "utf8"));
  assert.equal(active.poolRun.sessionId, sessionId);
});

test("claude runs are measured from the stream-json result", (t) => {
  const s = sandbox(t);
  const r = s.runPool("claude", [], ["-p", "--output-format", "stream-json", "--verbose", "claude-fixture"]);
  assert.deepEqual(r.announced, [r.child.mission]);
  const m = s.readArchived(r.child.mission);
  assert.equal(m.usage.totalTokens, 135);
  assert.equal(m.usage.costUsd, 0.01);
  assert.equal(m.model, "claude-sonnet-4-6");
});

test("SessionStart shows the pool card only to a delegador session", (t) => {
  const s = sandbox(t);
  s.run(["memory", "init", "pool-fixture"]);
  s.run(["role", "set", "delegador", "--session", sessionId, "--client", "codex"]);
  const start = (session, env = s.env) => {
    const out = execFileSync(process.execPath, [hookBin, "codex"], {
      cwd: repoRoot, env, encoding: "utf8", timeout: 10_000, stdio: ["pipe", "pipe", "pipe"],
      input: JSON.stringify({ hook_event_name: "SessionStart", cwd: repoRoot, session_id: session }),
    }).trim();
    return out ? JSON.parse(out).hookSpecificOutput?.additionalContext ?? "" : "";
  };
  const card = start(sessionId).split("\n").filter((l) => /^(PATHOS · Despache|pathos pool run|Cota do pool)/.test(l));
  // On Windows the pool does not suggest Codex, so the card falls to the Claude account.
  assert.deepEqual(card, process.platform === "win32" ? [
    "PATHOS · Despache por pathos pool run",
    'pathos pool run claude --account fixture -- -p --output-format stream-json --verbose "Descreva a tarefa"',
    "Cota do pool · claude/fixture · sem leitura de cota local",
  ] : [
    "PATHOS · Despache por pathos pool run",
    'pathos pool run codex --account b -- exec --json -m gpt-6.2-sol "Descreva a tarefa"',
    "Cota do pool · codex/b · 88% livres na janela mais apertada (leitura local)",
  ]);
  assert.doesNotMatch(start("another-session"), /Cota do pool/);
  assert.doesNotMatch(start(sessionId, { ...s.env, PATHOS_POOL_CONFIG: join(s.temp, "unconfigured.json") }), /Cota do pool/);
});

test("permissionHint adds --no-mission when the run opted out", () => {
  const hint = permissionHint("codex", ["exec", "--json", "x"], { noMission: true, account: "b" });
  assert.match(hint, /pathos pool run codex --account b --no-mission -- exec/);
  assert.doesNotMatch(permissionHint("codex", ["exec", "x"], {}), /--no-mission/);
});
