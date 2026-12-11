import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildPaceReport, readQuotaLive } from "../bin/usage-pace-cli.mjs";
import { computePace, lowQuotaAlerts, paceLabel } from "../bin/usage-pace.mjs";
import { saveQuota } from "../bin/usage-quota.mjs";
import { renderStatusline } from "../bin/statusline.mjs";

const WINDOW = 5 * 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 8, 12, 0, 0);

test("pace state thresholds distinguish slack, on pace and exhaustion", () => {
  assert.equal(computePace({ usedPercent: 0, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 10 }).state, "folga");
  assert.equal(computePace({ usedPercent: 50, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 2 }).state, "no ritmo");
  assert.equal(computePace({ usedPercent: 30, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 5 }).state, "vai estourar antes de renovar");
  // +9 points projects past 100% but stays "no ritmo"; exactly +10 is exhaustion.
  const near = computePace({ usedPercent: 59, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 2 });
  assert.equal(near.state, "no ritmo");
  assert.equal("estimatedAt" in near, false);
  assert.equal(computePace({ usedPercent: 60, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 2 }).state, "vai estourar antes de renovar");
  const projected = computePace({ usedPercent: 20, windowStart: START, windowMs: WINDOW, now: START + WINDOW / 10 });
  assert.equal(projected.state, "vai estourar antes de renovar");
  assert.equal(projected.estimatedAt, START + WINDOW / 2);
});

test("early in the window (<10% elapsed) it does not project unless use is already >= 50%", () => {
  const week = 7 * 24 * 3600_000;
  const early = computePace({ usedPercent: 15, windowStart: START, windowMs: week, now: START + week * 0.0235 });
  assert.equal(early.state, "cedo para projetar");
  assert.equal("projectionPercent" in early, false);
  assert.equal("estimatedAt" in early, false);
  assert.equal(paceLabel(early, START), "");
  assert.equal(computePace({ usedPercent: 50, windowStart: START, windowMs: week, now: START + week * 0.0235 }).state, "vai estourar antes de renovar");
});

test("estimated exhaustion shows the date when it is not today (local zone)", () => {
  const now = Date.UTC(2026, 11, 8, 7, 21);
  const same = paceLabel({ state: "vai estourar antes de renovar", estimatedAt: Date.UTC(2026, 11, 8, 20, 0) }, now, "UTC");
  const other = paceLabel({ state: "vai estourar antes de renovar", estimatedAt: Date.UTC(2026, 11, 9, 2, 46) }, now, "UTC");
  assert.equal(same, "estoura ~20:00");
  assert.equal(other, "estoura ~09/12 02:46");
});

test("pace accepts a reset time, avoids division by zero at window start and rejects missing or expired data", () => {
  const atStart = computePace({ usedPercent: 15, resetsAt: START + WINDOW, windowMs: WINDOW, now: START });
  assert.equal(atStart.pace, 15);
  assert.equal("projectionPercent" in atStart, false);
  assert.equal(atStart.state, "cedo para projetar");
  assert.deepEqual(computePace({ usedPercent: 20, windowMs: WINDOW, now: START }), { state: "sem leitura" });
  assert.deepEqual(computePace({ usedPercent: 20, resetsAt: START, windowMs: WINDOW, now: START }), { state: "sem leitura" });
  assert.deepEqual(computePace({ usedPercent: 101, windowStart: START, windowMs: WINDOW, now: START }), { state: "sem leitura" });
});

test("pace report uses quota window readers and exposes the versioned JSON schema", () => {
  const now = START + WINDOW / 10;
  const report = buildPaceReport({ five_hour: { usedPercent: 20, windowMinutes: 300, resetsAt: (START + WINDOW) / 1000 } }, { now });
  assert.equal(report.schema, "pathos-usage-pace-v1");
  assert.equal(report.windows[0].state, "vai estourar antes de renovar");
  assert.match(report.windows[0].marker, /^estoura ~/);
  assert.deepEqual(buildPaceReport(undefined, { now }), { schema: "pathos-usage-pace-v1", windows: [] });
});

test("status line adds one pace label and the exhaustion marker", () => {
  const above = renderStatusline({}, { now: START, timeZone: "UTC", quota: {
    five_hour: { usedPercent: 15, windowMinutes: 300, resetsAt: (START + WINDOW) / 1000 },
  } });
  assert.doesNotMatch(above, /estoura/);
  assert.match(above, /· ritmo ok ·/);
  const exhausts = renderStatusline({}, { now: START + WINDOW / 10, timeZone: "UTC", quota: {
    five_hour: { usedPercent: 20, windowMinutes: 300, resetsAt: (START + WINDOW) / 1000 },
  } });
  assert.match(exhausts, /estoura ~/);
  assert.match(exhausts, /· vai faltar ·/);
  const onPace = renderStatusline({}, { now: START + WINDOW / 2, quota: {
    five_hour: { usedPercent: 50, windowMinutes: 300, resetsAt: (START + WINDOW) / 1000 },
  } });
  assert.doesNotMatch(onPace, /estoura/);
  assert.match(onPace, /· ritmo ok ·/);
  const ahead = renderStatusline({}, { now: START + WINDOW / 2, quota: {
    five_hour: { usedPercent: 55, windowMinutes: 300, resetsAt: (START + WINDOW) / 1000 },
  } });
  assert.match(ahead, /· acelerado ·/);
});

test("usage pace CLI provides its own help and JSON output", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "pathos-pace-cli-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
  });
  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  const env = { ...process.env, PATHOS_MEMORY_HOME: folder, NO_COLOR: "1" };
  const help = spawnSync(process.execPath, [cli, "usage", "pace", "--help"], { env, encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /pathos usage pace \[--client claude\|codex\|antigravity\] \[--json\]/);
  const start = Date.now() - WINDOW / 10;
  saveQuota("claude", { five_hour: { usedPercent: 20, windowMinutes: 300, resetsAt: (start + WINDOW) / 1000, observedAt: nowSeconds() } });
  const result = spawnSync(process.execPath, [cli, "usage", "pace", "--client", "claude", "--json"], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).schema, "pathos-usage-pace-v1");
});

test("low quota alert fires under 15% remaining, per engine, and stays silent otherwise", (t) => {
  const alerts = lowQuotaAlerts({
    claude: { five_hour: { usedPercent: 90 }, seven_day: { usedPercent: 10 } },
    codex: { primary: { usedPercent: 85 } },
    antigravity: { "5h": { usedPercent: 99.5 } },
  });
  assert.deepEqual(alerts.map((a) => a.line), ["cota baixa: claude 10%", "cota baixa: antigravity 1%"]);
  assert.deepEqual(lowQuotaAlerts({ claude: undefined, codex: {} }), []);

  const folder = mkdtempSync(join(tmpdir(), "pathos-pace-low-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: folder, NO_COLOR: "1" };
  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = folder;
  t.after(() => { if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME; else process.env.PATHOS_MEMORY_HOME = previous; });
  saveQuota("claude", { five_hour: { usedPercent: 95, windowMinutes: 300, resetsAt: nowSeconds() + 3600, observedAt: nowSeconds() } });
  for (const args of [["usage", "pace", "--client", "claude"], ["usage", "models"]]) {
    const out = spawnSync(process.execPath, [cli, ...args], { env, encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /cota baixa: claude 5%/);
  }
});

test("codex pace reads the newest rollout sample even when it is old", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pathos-pace-codex-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.now();
  const at = new Date(now - 3 * 3600_000);
  const day = join(home, "sessions", String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, "0"), String(at.getDate()).padStart(2, "0"));
  mkdirSync(day, { recursive: true });
  const line = (o) => JSON.stringify(o);
  writeFileSync(join(day, "rollout-x.jsonl"), [
    line({ type: "session_meta", timestamp: at.toISOString(), payload: { id: "abc", cwd: "D:/x" } }),
    line({ type: "event_msg", timestamp: at.toISOString(), payload: { type: "token_count", rate_limits: { limit_id: "codex",
      primary: { used_percent: 97, window_minutes: 300, resets_at: Math.round(now / 1000) + 3600 } } } }),
  ].join("\n") + "\n");
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  const { quota } = await readQuotaLive("codex", now);
  assert.equal(quota.five_hour.usedPercent, 97);
  assert.equal(lowQuotaAlerts({ codex: quota })[0].line, "cota baixa: codex 3%");
});

function nowSeconds() {
  return Math.round(Date.now() / 1000);
}
