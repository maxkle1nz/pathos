import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildMissionPlan, formatMissionPlan } from "../bin/mission-plan.mjs";
import { missionQuotaDelta } from "../bin/mission-measurement.mjs";
import { saveQuota } from "../bin/usage-quota.mjs";
import { providerRefusal, setAccountRefusal, loadPoolState, selectAccountOrder, loadPoolConfig } from "../bin/pool.mjs";

const CLI = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const CODEX = "gpt-6.2-sol";
const CLAUDE = "claude-opus-5-5";
const HYDROGEN = "gemini-4-hydrogen";
const AGY_SESSION = "11111111-2222-3333-4444-555555555555";

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function jsonl(path, rows) {
  write(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

function fixture(t) {
  const root = mkdtempSync(join(process.env.PATHOS_MEMORY_HOME && existsSync(process.env.PATHOS_MEMORY_HOME)
    ? process.env.PATHOS_MEMORY_HOME : tmpdir(), "mission-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
    PATHOS_MEMORY_HOME: join(root, "memory"), PATHOS_POOL_CONFIG: join(root, "pool", "accounts.json"),
    PATHOS_POOL_STATE: join(root, "pool", "state.json"), PATHOS_USAGE_RATES: join(root, "rates.json"),
    CODEX_HOME: join(root, "codex-a"), CLAUDE_CONFIG_DIR: join(root, "claude-a"),
    PATHOS_AGY_SCRIPT: join(root, "fake-agy.py"),
  };
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
    cwd, env, encoding: "utf8", timeout: 30_000, windowsHide: true,
  });
  const cli = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout.trim();
  };
  const json = (...args) => JSON.parse(cli(...args, "--json"));
  const now = Date.now();
  const reset = Math.floor(now / 1000) + 3600;
  const agy = (remainingFraction) => ({ groups: [{ displayName: "Gemini", buckets: [
    { bucketId: "gemini_5h", window: "5h", remainingFraction, resetTime: new Date(reset * 1000).toISOString() },
  ] }] });
  const accounts = { codex: [], claude: [] };
  function account(client, name, properties = {}) {
    const home = join(root, `${client}-${name}`);
    const models = [client === "codex" ? CODEX : CLAUDE];
    write(join(home, client === "codex" ? "auth.json" : ".credentials.json"), "");
    accounts[client].push({ name, home, models, ...properties });
    write(env.PATHOS_POOL_CONFIG, JSON.stringify(accounts));
    return home;
  }
  function codex(home, id, usedPercent, total, resetsAt = reset) {
    const path = join(home, "sessions", `rollout-${id}.jsonl`);
    const counts = { input_tokens: total - 500, cached_input_tokens: total - 2500, output_tokens: 500, total_tokens: total };
    jsonl(path, [
      { type: "session_meta", payload: { id, cwd } },
      { type: "turn_context", payload: { model: CODEX, service_tier: "default" } },
      { type: "event_msg", timestamp: new Date().toISOString(), payload: {
        type: "token_count", info: { total_token_usage: counts, last_token_usage: counts },
        rate_limits: { primary: { used_percent: usedPercent, window_minutes: 300, resets_at: resetsAt } },
      } },
    ]);
    return path;
  }
  const claudeQuota = (home, usedPercent, resetsAt = reset) => saveQuota("claude", {
    five_hour: { usedPercent, windowMinutes: 300, resetsAt, observedAt: Math.floor(now / 1000) },
  }, { ...env, CLAUDE_CONFIG_DIR: home });
  return { root, cwd, env, now, reset, agy, account, codex, claudeQuota, run, cli, json };
}

test("provider refusals exclude automatic dispatch and plans until explicit recovery", async (t) => {
  const f = fixture(t);
  f.account("claude", "a");
  f.account("claude", "b");
  assert.equal(providerRefusal("Error: authentication failed."), "autenticação recusada pelo provedor");
  assert.equal(providerRefusal("Error: subscription expired."), "assinatura indisponível no provedor");
  assert.equal(providerRefusal("request failed: timeout"), null);
  assert.equal(providerRefusal('{"type":"result","result":"authentication failed"}'), null);
  const refusalLine = "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at example.invalid or use an API key";
  assert.equal(providerRefusal("", refusalLine), "assinatura indisponível no provedor");
  assert.equal(providerRefusal("", JSON.stringify({ type: "result", result: refusalLine })), null);
  assert.equal(providerRefusal("", `O agente disse: ${refusalLine}`), null);
  await setAccountRefusal("claude", "a", "autenticação recusada pelo provedor", { env: f.env });
  const config = loadPoolConfig(f.env);
  const state = loadPoolState(f.env);
  const blocked = structuredClone(state);
  blocked.claude.a.until = Date.now() / 1000 + 3600;
  assert.ok(!selectAccountOrder("claude", ["--model", CLAUDE], { config, state: blocked, env: f.env, wantAccount: "a" }).order.some(acc => acc.name === "a"));
  assert.deepEqual(selectAccountOrder("claude", ["--model", CLAUDE], { config, state, env: f.env }).order.map((a) => a.name), ["b"]);
  assert.equal(selectAccountOrder("claude", ["--model", CLAUDE], { config, state, env: f.env, wantAccount: "a" }).order[0].name, "a");
  const plan = await buildMissionPlan("brief", { cwd: f.cwd, env: f.env, platform: "linux", runAgyFn: async () => ({}) });
  assert.ok(!plan.options.some((option) => option.client === "claude" && option.account === "a"));
  assert.match(formatMissionPlan(plan), /doctor --live/);
  await setAccountRefusal("claude", "a", null, { env: f.env });
  assert.equal(loadPoolState(f.env).claude.a.providerRefusal, undefined);
});

test("mission plan ranks model medians by account headroom, reserve and paid status", async (t) => {
  const f = fixture(t);
  const home = f.account("codex", "a");
  f.codex(home, "baseline", 60, 10_000);
  f.codex(f.account("codex", "full"), "other", 100, 10_000);
  f.codex(f.account("codex", "late"), "other", 90, 10_000);
  f.claudeQuota(f.account("claude", "a", { reserve: true }), 4);
  f.account("claude", "api", { paid: true });
  const history = [
    ["a", 900_000, 3, 40, 0], ["a", 300_000, 1, 10, 2], ["a", 500_000, 2, 25, 0], ["late", 500_000, 2, 25, 0],
  ].map(([account, totalTokens, costUsd, points, failures]) => ({
    quotaEnd: { client: "codex", account }, quotaDelta: { primary: points },
    usage: { model: CODEX, models: [CODEX], totalTokens, costUsd }, failures, finalState: "DONE",
  }));
  const brief = join(f.cwd, "BRIEF.md");
  write(brief, "Fixture content for planning only.\n");
  const plan = await buildMissionPlan(brief, {
    cwd: f.cwd, env: f.env, task: "code", now: f.now, history, platform: "linux",
    runAgyFn: async (command, args) => {
      assert.equal(command, "quota");
      assert.deepEqual(args, ["--raw"]);
      return { exitCode: 0, json: f.agy(0.8) };
    },
  });
  assert.equal(plan.schema, "pathos-mission-plan-v1");
  assert.equal(plan.brief.kind, "file");
  const [primary] = plan.options;
  assert.equal(primary.account, "a");
  assert.equal(primary.estimate.tokens, 500_000);
  assert.equal(primary.estimate.usd, 2);
  assert.equal(primary.estimate.penalty, 0.2125);
  assert.equal(primary.quota.headroomPercent, 40);
  assert.equal(primary.quota.windows.primary.resetsAt, f.reset);
  assert.equal(primary.quota.projectedPercent, 85);
  assert.equal(primary.quota.verdict, "cabe");
  const late = plan.options.find((option) => option.account === "late");
  assert.equal(late.quota.projectedPercent, 115);
  assert.equal(late.quota.verdict, "não cabe");
  const seed = plan.options.find((option) => option.model === HYDROGEN);
  assert.equal(seed.estimate.tokens, 8_500_000);
  assert.equal(seed.estimate.usd, 1.57);
  assert.ok(seed.estimate.penalty > 0);
  assert.equal(seed.quota.verdict, "aperta");
  assert.deepEqual(seed.quota.windows.gemini_5h.projectedRange, { min: 20, max: 120 });
  const [reserve, paid] = plan.options.slice(-2);
  assert.equal(reserve.reserve, true);
  assert.equal(reserve.estimate.source, "estimativa sem histórico");
  assert.deepEqual(reserve.estimate.tokensRange, { min: 3_000_000, max: 15_000_000 });
  assert.equal(paid.approval, "pedir OK do dono");
  assert.deepEqual(plan.excluded.map((row) => row.account), ["full"]);
  assert.ok(formatMissionPlan(plan).split("\n").length <= 5);

  const exhausted = await buildMissionPlan("Long text\n".repeat(2000), {
    cwd: f.cwd, env: f.env, now: f.now, history, platform: "linux",
    runAgyFn: async () => ({ exitCode: 0, json: f.agy(undefined) }),
  });
  assert.equal(exhausted.brief.kind, "text");
  assert.ok(exhausted.excluded.some((row) => row.account === "agy"));
  assert.ok(!exhausted.options.some((row) => row.account === "agy"));
});

test("mission CLI links a plan, scopes Codex telemetry to the pool account and calibrates forecasts", (t) => {
  const f = fixture(t);
  const home = f.account("codex", "b");
  f.account("claude", "api", { paid: true });
  const session = "a0123456-0000-0000-0000-0123456789ab";
  const log = f.codex(home, session, 60, 10_000);
  f.codex(f.env.CODEX_HOME, session, 17, 500_000);
  write(f.env.PATHOS_AGY_SCRIPT, "raise SystemExit(2)\n");
  const cold = f.json("mission", "plan", "Build a fixture", "--task", "code", "--allow-windows-uac");
  assert.equal(cold.options[0].quota.verdict, "aperta");
  const start = (id, plan) => f.json("mission", "start", "--id", id, "--workspace", ".", "--agent", `codex:${log}`,
    "--report", `${id}.md`, "--account", "b", "--model", CODEX, "--plan", plan).mission;
  const began = start("cold", cold.id);
  assert.equal(began.sessionId, session);
  assert.equal(began.quotaStart.account, "b");
  assert.equal(began.quotaStart.windows.primary.usedPercent, 60);
  const mismatch = f.run("mission", "done", "cold", "--session", "another-session");
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /differs from the registered session/);

  f.codex(home, session, 87, 150_000);
  write(join(f.cwd, "cold.md"), "Written after registration.\n");
  const done = f.json("mission", "done", "cold", "--failures", "2").mission;
  assert.equal(done.finalState, "DONE");
  assert.equal(done.quotaEnd.windows.primary.usedPercent, 87);
  assert.equal(done.quotaDelta.primary, 27);
  assert.equal(done.usage.sessionId, session);
  assert.equal(done.usage.totalTokens, 150_000);
  assert.equal(done.usage.cacheReadTokens, 147_500);
  assert.ok(done.usage.costUsd > 0);
  assert.equal(done.failures, 2);
  assert.equal(done.calibration.predicted.planId, cold.id);
  // 150k tokens sits below the measured no-history range (3M-15M), so calibration flags it.
  assert.equal(done.calibration.withinRange.tokens, false);

  f.codex(home, session, 65, 150_000);
  const warmText = f.cli("mission", "plan", "Build a fixture", "--allow-windows-uac");
  if (process.env.PATHOS_PLAN_EVIDENCE === "1") t.diagnostic(warmText);
  assert.equal(warmText.split("\n").length, 3);
  assert.match(warmText, /aperta · 92%/);
  assert.match(warmText, /pedir OK do dono/);
  const warm = f.json("mission", "plan", "Build a fixture", "--allow-windows-uac");
  assert.equal(warm.options[0].estimate.tokens, 150_000);
  assert.equal(warm.options[0].estimate.usd, done.usage.costUsd);
  assert.equal(warm.options[0].quota.projectedPercent, 92);
  start("warm", warm.id);
  f.codex(home, session, 8, 175_000, f.reset + 3600);
  write(join(f.cwd, "warm.md"), "Second fixture finished.\n");
  const afterReset = f.json("mission", "done", "warm").mission;
  assert.deepEqual(afterReset.quotaDelta, {});
  assert.equal(afterReset.calibration.error.quota.primary, null);
  const calibrated = f.json("mission", "plan", "--history");
  assert.equal(calibrated.rows.length, 2);
  assert.equal(calibrated.medianAbsoluteError.tokens, 25_000);
  assert.equal(calibrated.medianAbsoluteError.quotaPoints, null);
  assert.deepEqual(calibrated.rangeCoverage.tokens, { inside: 0, measured: 1 });
  const historyText = f.cli("mission", "plan", "--history");
  if (process.env.PATHOS_PLAN_EVIDENCE === "1") t.diagnostic(historyText);
  assert.match(historyText, /Dentro da faixa/);
  assert.notEqual(f.run("mission", "plan", "--history", "brief").status, 0);
});

test("Claude mission uses its own cached quota and an exact telemetry ID", (t) => {
  const f = fixture(t);
  const home = f.account("claude", "a");
  const other = f.account("claude", "other");
  f.claudeQuota(home, 10);
  f.claudeQuota(other, 99);
  const telemetry = (id, input) => ({ type: "assistant", sessionId: id, timestamp: new Date().toISOString(),
    message: { id, model: CLAUDE, usage: { input_tokens: input, output_tokens: 123 } } });
  jsonl(join(home, "projects", "fixture", "chosen.jsonl"), [telemetry("chosen", 321), telemetry("chosen-suffix", 999)]);
  const { mission: start } = f.json("mission", "start", "--id", "claude-fixture", "--workspace", ".", "--agent", `claude:${process.pid}`,
    "--report", "claude.md");
  assert.equal(start.quotaStart.client, "claude");
  assert.equal(start.quotaStart.windows.primary.usedPercent, 10);
  f.claudeQuota(home, 17);
  write(join(f.cwd, "claude.md"), "Completed manually.\n");
  const { mission: done } = f.json("mission", "done", "claude-fixture", "--session", "chosen");
  assert.equal(done.usage.totalTokens, 444);
  assert.equal(done.usage.model, CLAUDE);
  assert.equal(done.quotaDelta.primary, 7);
  assert.deepEqual(missionQuotaDelta(start.quotaStart, { ...done.quotaEnd, account: "other" }), {});
  assert.deepEqual(missionQuotaDelta(done.quotaEnd, start.quotaStart), {});
});

test("agent new snapshots agy before verified dispatch and archives recovered errors and native usage", (t) => {
  const f = fixture(t);
  const transcript = join(f.root, ".gemini", "antigravity-cli", "brain", AGY_SESSION, "transcript.jsonl");
  const probeState = join(f.root, "probe-state.json");
  const report = join(f.cwd, "agy.md");
  const timestamp = new Date().toISOString();
  jsonl(transcript, [
    { type: "ERROR_MESSAGE", step_index: 0, timestamp }, { type: "ERROR_MESSAGE", step_index: 1, timestamp },
    { type: "PLANNER_RESPONSE", status: "DONE", step_index: 2, timestamp, model: `${HYDROGEN}-high`,
      input_tokens: 100_000, cache_read_tokens: 700_000, output_tokens: 12_000, thinking_tokens: 8000 },
  ]);
  write(probeState, JSON.stringify(f.agy(0.8)));
  write(f.env.PATHOS_AGY_SCRIPT, [
    "import pathlib, sys",
    "cmd = sys.argv[1]",
    `state = pathlib.Path(${JSON.stringify(probeState)})`,
    "if cmd == 'quota':",
    "    print(state.read_text(encoding='utf-8'))",
    "elif cmd == 'new':",
    "    assert '--plan' not in sys.argv",
    `    pathlib.Path(${JSON.stringify(report)}).write_text('Finished during dispatch', encoding='utf-8')`,
    `    state.write_text(${JSON.stringify(JSON.stringify(f.agy(0.62)))}, encoding='utf-8')`,
    `    print(${JSON.stringify(JSON.stringify({ conversationId: AGY_SESSION }))})`,
    "elif cmd == 'show':",
    `    print(${JSON.stringify(JSON.stringify({ transcript }))})`,
    "elif cmd == 'ledger':",
    "    print('{\"entries\": []}')",
    "else:",
    "    raise SystemExit(2)",
  ].join("\n") + "\n");
  const plan = f.json("mission", "plan", "Agy fixture", "--allow-windows-uac");
  const began = f.json("agent", "new", "--yes", `--model=${HYDROGEN}-high`, "--here", "--mission", "agy-fixture", "--report", "agy.md",
    "--plan", plan.id, "Run a fake mission").mission;
  assert.equal(began.quotaStart.windows.gemini_5h.usedPercent, 20);
  assert.equal(began.sessionId, AGY_SESSION);
  assert.equal(began.prediction.model, HYDROGEN);
  const done = f.json("mission", "done", "agy-fixture").mission;
  assert.equal(done.finalState, "DONE");
  assert.equal(done.quotaEnd.windows.gemini_5h.usedPercent, 38);
  assert.equal(done.quotaDelta.gemini_5h, 18);
  assert.equal(done.failures, 2);
  assert.equal(done.usage.totalTokens, 820_000);
  assert.equal(done.usage.model, HYDROGEN);
  assert.ok(done.usage.costUsd > 0);
  assert.equal(done.calibration.error.tokens, -7_680_000);
  assert.equal(readFileSync(report, "utf8"), "Finished during dispatch");
});

test("mission plan keeps Codex accounts out on Windows unless the UAC flag is given", async (t) => {
  const f = fixture(t);
  f.codex(f.account("codex", "a"), "baseline", 10, 10_000);
  f.claudeQuota(f.account("claude", "a"), 4);
  const runAgyFn = async () => ({ exitCode: 0, json: f.agy(0.8) });
  const base = { cwd: f.cwd, env: f.env, now: f.now, runAgyFn };
  const win = await buildMissionPlan("Windows fixture", { ...base, platform: "win32" });
  assert.ok(!win.options.some((option) => option.client === "codex"));
  assert.ok(win.options.some((option) => option.client === "claude"));
  const row = win.excluded.find((item) => item.client === "codex");
  assert.match(row.reason, /^Windows: .*--allow-windows-uac/);
  assert.match(formatMissionPlan(win), /codex\/a fora do plano · Windows: /);
  const allowed = await buildMissionPlan("Windows fixture", { ...base, platform: "win32", allowWindowsUac: true });
  assert.ok(allowed.options.some((option) => option.client === "codex"));
  assert.ok(!allowed.excluded.some((item) => item.client === "codex"));
  const linux = await buildMissionPlan("Windows fixture", { ...base, platform: "linux" });
  assert.ok(linux.options.some((option) => option.client === "codex"));
});

test("private file briefs expose only a generic suggestion", async t => {
  const f = fixture(t);
  for (const [file, body, expected] of [
    ["private.md", "Build private.js from sensitive.js:1-2 unchanged.", true],
    ["private.txt", "Montar uma tabela de verificação de artefatos copiando nomes e hashes de dois manifestos da beta", true],
    ["private.md", "Compare hashes de dois manifestos e copie nomes", false],
    ["private.md", "Copy names from reports with the existing script", false],
    ["private.md", "Copy names from reports" + " ".repeat(16384), false],
    ["private.md", "Copy names from reports\0", false],
    ["private.bin", "Copy names from reports", false],
  ]) {
    write(join(f.cwd, file), body);
    const plan = await buildMissionPlan(file, { cwd: f.cwd, env: f.env, now: f.now,
      platform: "linux", runAgyFn: async () => ({ exitCode: 0, json: f.agy(0.8) }) });
    assert.equal(Boolean(plan.hint), expected, file);
    assert.doesNotMatch(JSON.stringify(plan), /sensitive\.js|private\.js|artefatos/);
    if (expected) assert.match(plan.hint, /n1nd --root . plan/);
  }
});
