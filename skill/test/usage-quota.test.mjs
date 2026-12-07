import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { claudeQuota, loadQuota, responseLine, saveQuota } from "../bin/usage-quota.mjs";
import { renderStatusline, statusline } from "../bin/statusline.mjs";
import { renderDashboard } from "../bin/usage-dashboard.mjs";
import { quotaDelta } from "../bin/memory.mjs";

const NOW = Date.UTC(2026, 11, 6, 22, 0, 0);
const SEC = Math.round(NOW / 1000);
const payload = (extra = {}) => ({
  session_id: "s1", model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: { context_window_size: 1000000,
    current_usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 66000 } },
  rate_limits: { five_hour: { used_percentage: 42.4, resets_at: SEC + 3600 },
    seven_day: { used_percentage: 18, resets_at: SEC + 4 * 86400 } },
  ...extra,
});

function home(t) {
  const folder = mkdtempSync(join(tmpdir(), "pathos-quota-"));
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

test("Claude status line quota maps to the Codex quota shape", () => {
  const quota = claudeQuota(payload(), NOW);
  assert.deepEqual(Object.keys(quota), ["five_hour", "seven_day"]);
  assert.equal(quota.five_hour.usedPercent, 42.4);
  assert.equal(quota.five_hour.windowMinutes, 300);
  assert.equal(quota.seven_day.windowMinutes, 10080);
  assert.equal(quota.five_hour.observedAt, SEC);
  assert.equal(claudeQuota({ rate_limits: { five_hour: { resets_at: "2026-12-06T23:00:00Z", used_percentage: 5 } } }, NOW)
    .five_hour.resetsAt, Math.round(Date.parse("2026-12-06T23:00:00Z") / 1000));
  assert.equal(claudeQuota({ rate_limits: null }), undefined);
  assert.equal(claudeQuota({}), undefined);
});

test("Quota cache is account-wide, expires when stale and drops windows that already reset", (t) => {
  home(t);
  assert.equal(loadQuota("claude", NOW), undefined);
  saveQuota("claude", claudeQuota(payload(), NOW));
  assert.equal(loadQuota("claude", NOW + 60000).five_hour.usedPercent, 42.4);
  assert.equal(loadQuota("claude", NOW + 31 * 60000), undefined);
  const afterFiveHourReset = loadQuota("claude", NOW + 3601 * 1000, 10 * 3600 * 1000);
  assert.deepEqual(Object.keys(afterFiveHourReset), ["seven_day"]);
  assert.equal(saveQuota("other", {}), false);
});

test("Status line shows model, context and plan quota without dollars", (t) => {
  home(t);
  const line = statusline(JSON.stringify(payload()), { now: NOW, timeZone: "UTC" });
  assert.match(line, /^PATHOS · Opus 5\.5 · ctx 68k\/1M 7% · 5h 42% até 23:00 · sem 18% até /);
  assert.doesNotMatch(line, /\$|US\$/);
  // The reading was cached for the next sample.
  assert.equal(loadQuota("claude", NOW).seven_day.usedPercent, 18);
  // A render without rate limits reuses the cached reading.
  assert.match(statusline(JSON.stringify(payload({ rate_limits: undefined })), { now: NOW, timeZone: "UTC" }), /5h 42%/);
});

test("Status line explains missing quota and survives bad input", (t) => {
  home(t);
  assert.match(renderStatusline({ rate_limits_available: false }), /não se aplica \(API\)/);
  assert.match(statusline("not json"), /^PATHOS · cota: aguardando leitura$/);
  assert.match(renderStatusline(payload(), { quota: claudeQuota(payload(), NOW), now: NOW, color: true }), /\x1b\[32m5h 42%/);
});

test("Status line runs as a Claude Code command", (t) => {
  const folder = home(t);
  const script = fileURLToPath(new URL("../bin/statusline.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(payload()),
    env: { ...process.env, PATHOS_MEMORY_HOME: folder, NO_COLOR: "1" }, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^PATHOS · Opus 5\.5 · ctx 68k\/1M 7% · 5h 42%/);
});

test("Per-answer line leads with the quota cost, then delta, context and quota", () => {
  const metric = { totalTokens: 900, context: { inputTokens: 138583, windowTokens: 475000 },
    quota: claudeQuota(payload(), NOW) };
  const line = responseLine({ metric, delta: { totalTokens: 412358, cacheReadTokens: 400000, outputTokens: 3020, estimatedUsd: 0.05 } }, NOW);
  assert.match(line, /^PATHOS · Δ 412\.358 tok desde a última leitura \(cache lido 400\.000 · saída 3\.020\) · ≈US\$ 0,05 equiv\. API · ctx 138\.583\/475\.000 \(29%\) · cota 5h 42% até /);
  const costly = responseLine({ metric, delta: { totalTokens: 10, quota: { five_hour: { points: 0, estimate: 0.37 }, seven_day: { points: 0 } } } }, NOW);
  assert.match(costly, /^PATHOS · custo 5h ≈0,37% · sem <1% · Δ 10 tok/);
  assert.doesNotMatch(costly, /↻/);
  assert.match(responseLine({ metric, delta: null }, NOW), /primeira leitura: 900 tok/);
  assert.equal(responseLine({ metric, delta: { totalTokens: 0 } }), "");
  assert.equal(responseLine({ metric, unchanged: true, delta: {} }), "");
  assert.equal(responseLine(""), "");
  assert.match(responseLine({ metric: { totalTokens: 5 }, delta: null }), /cota indisponível/);
});

test("Dashboard leads with plan quota and labels dollars as an API equivalent", () => {
  const quota = claudeQuota(payload(), NOW);
  const html = renderDashboard("demo", [{ client: "claude", session: "abc", mark: "m", source: "native-claude",
    totalTokens: 1, quota, estimatedUsd: 1.5 }], false, NOW);
  assert.match(html, /Cota do plano<\/h4><ul class="quota"><li class="ok"><span>5h<\/span><b>42%/);
  assert.match(html, /Equivalente API \(estimativa\)/);
  assert.match(renderDashboard("demo", [{ client: "claude", session: "x", source: "native-claude", totalTokens: 1 }]),
    /Cota do plano indisponível/);
});

test("Quota delta measures whole points and estimates the share of one answer", () => {
  const reading = (totalTokens, five, resetsAt = SEC + 3600) => ({ session: "h", source: "native-claude", totalTokens,
    quota: { five_hour: { usedPercent: five, resetsAt }, seven_day: { usedPercent: 10, resetsAt: SEC + 86400 } } });
  const history = [reading(3000, 41), reading(1000, 40)];
  const delta = quotaDelta(history, history[0], reading(4000, 42), 1000);
  assert.deepEqual(delta.five_hour, { points: 1, estimate: 0.67 });
  assert.deepEqual(delta.seven_day, { points: 0 });
  // A window that reset between readings has no comparable delta.
  assert.equal(quotaDelta(history, history[0], reading(4000, 2, SEC + 99999), 1000).five_hour, undefined);
});
