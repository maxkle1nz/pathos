import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { antigravityQuota, claudeQuota, loadQuota, quotaEntries, responseLine, saveQuota, windowLabel } from "../bin/usage-quota.mjs";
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
  const previousRefresh = process.env.PATHOS_STATUSLINE_REFRESH;
  process.env.PATHOS_MEMORY_HOME = folder;
  // The pool line would start a detached refresh into this temp folder.
  process.env.PATHOS_STATUSLINE_REFRESH = "off";
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    if (previousRefresh === undefined) delete process.env.PATHOS_STATUSLINE_REFRESH;
    else process.env.PATHOS_STATUSLINE_REFRESH = previousRefresh;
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

test("Quota cache expires when stale and drops windows that already reset", (t) => {
  home(t);
  assert.equal(loadQuota("claude", NOW), undefined);
  saveQuota("claude", claudeQuota(payload(), NOW));
  assert.equal(loadQuota("claude", NOW + 60000).five_hour.usedPercent, 42.4);
  assert.equal(loadQuota("claude", NOW + 31 * 60000), undefined);
  const afterFiveHourReset = loadQuota("claude", NOW + 3601 * 1000, 10 * 3600 * 1000);
  assert.deepEqual(Object.keys(afterFiveHourReset), ["seven_day"]);
  assert.equal(saveQuota("other", {}), false);
});

test("saveQuota retains the global cache and writes Claude readings by normalized config directory", (t) => {
  const folder = home(t);
  const quotaDir = join(folder, "quota");
  const defaultDir = join(folder, ".claude");
  const customDir = join(folder, "Claude-B");
  const env = { PATHOS_MEMORY_HOME: folder, USERPROFILE: folder, HOME: folder };
  const defaultQuota = claudeQuota(payload(), NOW);
  const customQuota = { five_hour: { ...defaultQuota.five_hour, usedPercent: 5 } };

  const cacheFor = (dir) => {
    const path = process.platform === "win32" ? dir.toLowerCase() : dir;
    const id = createHash("sha1").update(path).digest("hex").slice(0, 12);
    return join(quotaDir, `claude@${id}.json`);
  };
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saveQuota("claude", defaultQuota, env), true);
  assert.deepEqual(read(join(quotaDir, "claude.json")), defaultQuota);
  assert.equal(saveQuota("claude", customQuota, { ...env, CLAUDE_CONFIG_DIR: `${folder}/ignored/../Claude-B/` }), true);
  assert.deepEqual(read(cacheFor(defaultDir)), defaultQuota);
  assert.deepEqual(read(cacheFor(customDir)), customQuota);
  assert.deepEqual(read(join(quotaDir, "claude.json")), customQuota);
});

test("Status line shows model, context and plan quota without dollars", (t) => {
  home(t);
  const line = statusline(JSON.stringify(payload()), { now: NOW, timeZone: "UTC" });
  assert.match(line, /^PATHOS · Opus 5\.5 · ctx 68k\/1M 7% · ritmo ok · 5h 42% até 23:00 · sem 18% até /);
  assert.doesNotMatch(line, /\$|US\$/);
  // The reading was cached for the next sample.
  assert.equal(loadQuota("claude", NOW).seven_day.usedPercent, 18);
  // A render without rate limits reuses the cached reading.
  assert.match(statusline(JSON.stringify(payload({ rate_limits: undefined })), { now: NOW, timeZone: "UTC" }), /5h 42%/);
});

test("Status line explains missing quota and survives bad input", (t) => {
  home(t);
  assert.match(renderStatusline({ rate_limits_available: false }), /não se aplica \(API\)/);
  assert.deepEqual(statusline("not json").split(/\r?\n/), ["PATHOS · cota: aguardando leitura", "pool · atualizando…"]);
  assert.match(renderStatusline(payload(), { quota: claudeQuota(payload(), NOW), now: NOW, color: true }), /\x1b\[32m5h 42%/);
});

test("Status line runs as a Claude Code command", (t) => {
  const folder = home(t);
  const script = fileURLToPath(new URL("../bin/statusline.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(payload()),
    env: { ...process.env, PATHOS_MEMORY_HOME: folder, NO_COLOR: "1" }, encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^PATHOS · Opus 5\.5 · ctx 68k\/1M 7% · (?:[a-z ]+ · )?5h 42%/);
});

test("Cold Claude Code status line reads current OAuth quota and caches it by account", (t) => {
  const folder = home(t);
  const configDir = join(folder, "active-account");
  mkdirSync(configDir);
  writeFileSync(join(configDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "fixture" } }));
  const preload = join(folder, "mock-usage.mjs");
  writeFileSync(preload, [
    'globalThis.fetch = async (url, options) => {',
    '  if (url !== "https://api.anthropic.com/api/oauth/usage" || options.redirect !== "error" ||',
    '      options.headers.Authorization !== "Bearer fixture") throw Error("Unexpected request");',
    '  return new Response(JSON.stringify({ five_hour: { utilization: 0 }, seven_day: { utilization: 65 } }));',
    '};',
  ].join("\n"));
  const script = fileURLToPath(new URL("../bin/statusline.mjs", import.meta.url));
  const env = { PATHOS_MEMORY_HOME: folder, CLAUDE_CONFIG_DIR: configDir, PATHOS_STATUSLINE_REFRESH: "", NO_COLOR: "1" };
  const run = (input, overrides = {}) => {
    const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, script], {
      input: JSON.stringify(input), env: { ...env, ...overrides }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const input = { session_id: "s1", model: { display_name: "Sonnet" } };
  assert.match(run(input, { ANTHROPIC_API_KEY: "fixture-key" }), /aguardando leitura/);
  assert.match(run(input), /^PATHOS · Sonnet · 5h 0% · sem 65%/);
  assert.equal(loadQuota("claude", Date.now(), undefined, { account: true, env }).seven_day.usedPercent, 65);
  assert.match(run({ ...input, rate_limits_available: false }), /não se aplica \(API\)/);
});



test("Status line reuses only a reading from its current Claude account", (t) => {
  const folder = home(t);
  const script = fileURLToPath(new URL("../bin/statusline.mjs", import.meta.url));
  const customDir = join(folder, "Claude-A");
  const env = { ...process.env, NO_COLOR: "1" };
  const run = (input, configDir) => {
    const result = spawnSync(process.execPath, [script], { input: JSON.stringify(input),
      env: { ...env, CLAUDE_CONFIG_DIR: configDir }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const now = Math.floor(Date.now() / 1000);
  assert.match(run({ rate_limits: { five_hour: { used_percentage: 45, resets_at: now + 3600 } } }, customDir), /5h 45%/);
  const equivalentDir = process.platform === "win32" ? customDir.toUpperCase() : customDir;
  assert.match(run({}, equivalentDir), /5h 45%/);
  assert.match(run({}, join(folder, "Claude-B")), /cota: aguardando leitura/);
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

test("Antigravity quota maps buckets, clamps percentages, and skips invalid entries", () => {
  const sample = {
    response: {
      groups: [
        {
          displayName: "Gemini Models",
          buckets: [
            { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.750186, resetTime: "2026-12-12T21:57:42Z" },
            { bucketId: "gemini-5h", window: "5h", remainingFraction: 1, resetTime: "2026-12-07T05:41:27Z" },
          ],
        },
        {
          displayName: "Claude and GPT models",
          buckets: [
            { bucketId: "3p-weekly", window: "weekly", remainingFraction: 1 },
            { bucketId: "3p-5h", window: "5h", remainingFraction: 1 },
          ],
        },
      ],
    },
  };
  const wrapped = antigravityQuota(sample, NOW);
  assert.deepEqual(Object.keys(wrapped), ["gemini_weekly", "gemini_5h", "3p_weekly", "3p_5h"]);
  assert.equal(wrapped.gemini_weekly.usedPercent, 25);
  assert.equal(wrapped.gemini_weekly.windowMinutes, 10080);
  assert.equal(wrapped.gemini_weekly.resetsAt, Math.round(Date.parse("2026-12-12T21:57:42Z") / 1000));
  assert.equal(wrapped.gemini_weekly.observedAt, SEC);
  assert.equal(wrapped["3p_5h"].usedPercent, 0);
  assert.equal(wrapped["3p_5h"].windowMinutes, 300);
  assert.equal("resetsAt" in wrapped["3p_5h"], false);
  assert.deepEqual(
    quotaEntries(wrapped).map(([name, entry]) => [name, windowLabel(entry, name)]),
    [["gemini_5h", "5h·gemini"], ["3p_5h", "5h·3p"], ["gemini_weekly", "sem·gemini"], ["3p_weekly", "sem·3p"]],
  );

  const unwrapped = antigravityQuota({
    groups: [{
      buckets: [
        { bucketId: "low-5h", window: "5h", remainingFraction: 1.4 },
        { bucketId: "high-weekly", window: "weekly", remainingFraction: -0.2 },
        { bucketId: "dec-5h", window: "5h", remainingFraction: 0.876 },
        { bucketId: "missing-frac", window: "5h" },
        { bucketId: "nan-frac", window: "5h", remainingFraction: Number.NaN },
        { bucketId: "bad-win", window: "daily", remainingFraction: 0.5 },
      ],
    }],
  }, NOW);
  assert.deepEqual(Object.keys(unwrapped), ["low_5h", "high_weekly", "dec_5h", "missing_frac", "nan_frac"]);
  assert.equal(unwrapped.low_5h.usedPercent, 0);
  assert.equal(unwrapped.high_weekly.usedPercent, 100);
  assert.equal(unwrapped.dec_5h.usedPercent, 12.4);
  // Protobuf zero omission: no fraction means an exhausted bucket.
  assert.equal(unwrapped.missing_frac.usedPercent, 100);
  assert.equal(unwrapped.nan_frac.usedPercent, 100);

  assert.equal(antigravityQuota(null), undefined);
  assert.equal(antigravityQuota({}), undefined);
  assert.equal(antigravityQuota({ groups: [{ buckets: [{ bucketId: "x", window: "daily", remainingFraction: 0.5 }] }] }), undefined);
});

test("CLI usage quota antigravity round-trips JSON to cache and rejects invalid JSON", (t) => {
  const folder = home(t);
  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  const payloadFile = join(folder, "agy-quota.json");
  const now = Date.now();
  const payload = {
    response: {
      groups: [
        {
          displayName: "Gemini Models",
          buckets: [
            { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.750186, resetTime: new Date(now + 7 * 86400000).toISOString() },
            { bucketId: "gemini-5h", window: "5h", remainingFraction: 1, resetTime: new Date(now + 5 * 3600000).toISOString() },
          ],
        },
        {
          displayName: "Claude and GPT models",
          buckets: [
            { bucketId: "3p-weekly", window: "weekly", remainingFraction: 1 },
            { bucketId: "3p-5h", window: "5h", remainingFraction: 1 },
          ],
        },
      ],
    },
  };
  writeFileSync(payloadFile, JSON.stringify(payload));

  const ok = spawnSync(process.execPath, [cli, "usage", "quota", "antigravity", "--file", payloadFile], {
    env: { ...process.env, PATHOS_MEMORY_HOME: folder, NO_COLOR: "1" }, encoding: "utf8",
  });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^5h·gemini 0% até .+ · 5h·3p 0% · sem·gemini 25% até .+ · sem·3p 0%\r?\n$/);
  const cached = loadQuota("antigravity", Date.now(), 60 * 1000);
  assert.equal(cached.gemini_weekly.usedPercent, 25);
  // Freshness alone cannot keep a reset window alive.
  const afterReset = loadQuota("antigravity", now + 8 * 86400000, 9 * 86400000);
  assert.equal(afterReset.gemini_weekly, undefined);
  assert.equal(afterReset.gemini_5h, undefined);
  assert.equal(afterReset["3p_5h"].usedPercent, 0);
  assert.equal(cached["3p_5h"].windowMinutes, 300);

  const emptyFolder = home(t);
  const bad = spawnSync(process.execPath, [cli, "usage", "quota", "antigravity", "--file", "-"], {
    input: "{not json",
    env: { ...process.env, PATHOS_MEMORY_HOME: emptyFolder, NO_COLOR: "1" }, encoding: "utf8",
  });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Invalid JSON/);
  assert.equal(existsSync(join(emptyFolder, "quota", "antigravity.json")), false);
});

test("Antigravity quota renders argon buckets in dashboard and opt-in Stop response line", (t) => {
  const folder = home(t);
  const quota = antigravityQuota({
    groups: [
      { buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.7 }] },
      { buckets: [{ bucketId: "3p-weekly", window: "weekly" }] },
      { buckets: [{ bucketId: "argon-5h", window: "5h", remainingFraction: 0.5 }] },
    ],
  }, NOW);
  assert.deepEqual(
    quotaEntries(quota).map(([name, entry]) => [name, windowLabel(entry, name)]),
    [["gemini_5h", "5h·gemini"], ["argon_5h", "5h·argon"], ["3p_weekly", "sem·3p"]],
  );
  const html = renderDashboard("demo", [{
    client: "antigravity", session: "ag-1", mark: "auto-stop", source: "native-antigravity",
    currentModel: "gemini-3-pro", totalTokens: 150, quota,
  }], false, NOW);
  assert.match(html, /<h2>Antigravity<\/h2><span>1 sessão<\/span>/);
  assert.match(html, /<span>5h·argon<\/span><b>50%<\/b>/);
  assert.match(html, /<span>sem·3p<\/span><b>100%<\/b>/);

  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
  const project = join(folder, "proj");
  const brain = join(folder, "home", ".gemini", "antigravity", "brain", "ag-sess");
  const transcript = join(brain, "transcript.jsonl");
  const fsEnv = { ...process.env, PATHOS_MEMORY_HOME: folder, HOME: join(folder, "home"), USERPROFILE: join(folder, "home"), NO_COLOR: "1" };
  // Create enrolled project + transcript + cached quota.
  mkdirSync(project, { recursive: true });
  mkdirSync(brain, { recursive: true });
  writeFileSync(transcript, JSON.stringify({ step_index: 1, model: "gemini-3-pro", input_tokens: 100, output_tokens: 20 }) + "\n");
  assert.equal(spawnSync(process.execPath, [cli, "memory", "init", "ag-demo"], { cwd: project, env: fsEnv, encoding: "utf8" }).status, 0);
  const liveQuota = antigravityQuota({
    groups: [
      { buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.7 }] },
      { buckets: [{ bucketId: "3p-weekly", window: "weekly" }] },
      { buckets: [{ bucketId: "argon-5h", window: "5h", remainingFraction: 0.5 }] },
    ],
  }, Date.now());
  assert.equal(saveQuota("antigravity", liveQuota), true);

  const payload = JSON.stringify({ hookEventName: "Stop", conversationId: "ag-sess", workspacePaths: [project], transcriptPath: transcript });
  const optedOut = spawnSync(process.execPath, [hook, "antigravity"], { input: payload, env: fsEnv, encoding: "utf8" });
  assert.equal(optedOut.status, 0);
  assert.deepEqual(JSON.parse(optedOut.stdout), { decision: "stop" });

  writeFileSync(transcript,
    JSON.stringify({ step_index: 1, model: "gemini-3-pro", input_tokens: 100, output_tokens: 20 }) + "\n" +
    JSON.stringify({ step_index: 2, model: "gemini-3-pro", input_tokens: 200, output_tokens: 50 }) + "\n");
  const optedIn = spawnSync(process.execPath, [hook, "antigravity"], {
    input: payload, env: { ...fsEnv, PATHOS_USAGE_LINE: "1" }, encoding: "utf8",
  });
  assert.equal(optedIn.status, 0);
  const parsed = JSON.parse(optedIn.stdout);
  assert.equal(parsed.decision, "stop");
  assert.match(parsed.systemMessage, /^PATHOS · custo 5h·gemini <1% · 5h·argon <1% · sem·3p <1% · Δ 250 tok desde a última leitura \(saída 50\) · ctx 200 · cota 5h·gemini 30% · 5h·argon 50% · sem·3p 100%$/);
});
