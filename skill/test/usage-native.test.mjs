import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseNativeFixture } from "../bin/usage-native.mjs";
import { renderDashboard } from "../bin/usage-dashboard.mjs";

function fixture(t, rows) {
  const folder = mkdtempSync(join(tmpdir(), "pathos-usage-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "sample.jsonl");
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  return file;
}

test("Codex usage separates live context, cache, and account quota", (t) => {
  const usage = { input_tokens: 100, cached_input_tokens: 80, output_tokens: 5,
    reasoning_output_tokens: 2, cache_write_input_tokens: 0, total_tokens: 105 };
  const file = fixture(t, [{ type: "turn_context", payload: { model: "sol" } }, {
    type: "event_msg", payload: { type: "token_count",
      info: { total_token_usage: usage, model_context_window: 475000, last_token_usage: { input_tokens: 60 } },
      rate_limits: { primary: { used_percent: 74, window_minutes: 10080 } },
    },
  }, { type: "assistant", content: "x".repeat(100000) }]);
  const result = parseNativeFixture("codex", file);
  assert.ok(result);
  assert.equal(result.currentModel, "sol");
  assert.equal(result.inputTokens, 20);
  assert.equal(result.totalTokens, 105);
  assert.equal(result.context.inputTokens, 60);
  assert.equal(result.context.windowTokens, 475000);
  assert.equal(result.quota.primary.usedPercent, 74);
});

test("Claude assistant fragments are deduplicated by ID; unsupported fields stay absent", (t) => {
  const entry = (id, usage) => ({ type: "assistant", message: { id, model: "claude-test", usage } });
  const file = fixture(t, [entry("m1", { input_tokens: 2, cache_read_input_tokens: 8, output_tokens: 3 }),
    entry("m1", { output_tokens: 7 }), entry("m2", { input_tokens: 10, output_tokens: 4 })]);
  const result = parseNativeFixture("claude", file);
  assert.equal(result.totalTokens, 31);
  assert.equal(result.context.inputTokens, 10);
  assert.equal(result.context.windowTokens, undefined);
  assert.equal(result.reasoningOutputTokens, undefined);
});

test("Codex prices each model and request length, freezes the active tier, and counts compaction once", (t) => {
  const event = (type, payload) => ({ type, payload });
  const msg = (type, fields) => event("event_msg", { type, ...fields });
  const counts = (input, cache, output) => ({
    input_tokens: input, cached_input_tokens: cache, output_tokens: output, total_tokens: input + output,
  });
  const token = (total, last) => msg("token_count", { info: {
    total_token_usage: total, last_token_usage: last,
  } });
  const long = counts(300000, 250000, 10000);
  const compact = counts(40, 20, 10);
  const short = counts(2000, 1000, 100);
  const file = fixture(t, [
    msg("thread_settings_applied", { thread_settings: { model: "gpt-6.2-sol", service_tier: "default" } }),
    msg("task_started"), event("turn_context", { model: "gpt-6.2-sol" }),
    token(long, long),
    msg("thread_settings_applied", { thread_settings: { model: "gpt-6.2-astra", service_tier: "priority" } }),
    event("token_usage_record", { response_id: "compaction", usage: compact }),
    event("compacted", { compaction_response_id: "compaction" }),
    event("compacted", { compaction_response_id: "compaction" }),
    token(long, compact),
    msg("task_started"), event("turn_context", { model: "gpt-6.2-astra" }),
    event("token_usage_record", { response_id: "other", usage: short }),
    token(counts(302000, 251000, 10100), short),
  ]);
  const result = parseNativeFixture("codex", file);
  assert.equal(result.totalTokens, 312100);
  assert.equal(result.pricing.compactionTokens, 50);
  assert.equal(result.pricing.pricedTokens, 312150);
  assert.equal(result.pricing.status, "complete");
  assert.equal(result.models["gpt-6.2-astra"].tiers.fast.totalTokens, 2100);
  assert.ok(Math.abs(result.totalCost - (0.4 + 0.000142 + 0.0248)) < 1e-10);
});

test("Codex keeps already-accounted compaction in the native total and flags an unknown rate", (t) => {
  const usage = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 2, total_tokens: 12 };
  const file = fixture(t, [
    { type: "turn_context", payload: { model: "unknown-model" } },
    { type: "token_usage_record", payload: { response_id: "compact", usage } },
    { type: "compacted", payload: { compaction_response_id: "compact" } },
    { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage } } },
  ]);
  const result = parseNativeFixture("codex", file);
  assert.equal(result.pricing.compactionTokens, 0);
  assert.equal(result.pricing.coveredTokens, 12);
  assert.equal(result.pricing.status, "partial");
  assert.equal(result.totalCost, undefined);
});

test("PATHOS panel prints escaped labels and renders native context separately", () => {
  const html = renderDashboard("<script>bad</script>", [{
    client: "codex", session: "abc", mark: "auto-stop", source: "native-codex",
    currentModel: "<script>test</script>", context: { inputTokens: 40, windowTokens: 100 },
    quota: { primary: { usedPercent: 74 } },
  }], true);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<progress max="100" value="40">/);
  assert.match(html, /<span>primary<\/span><b>74%<\/b>/);
  assert.match(html, /Sem amostras neste projeto/);
});

test("Claude prices 5m vs 1h cache writes and Haiku 100k context threshold from bundled catalog", (t) => {
  const entry = (id, model, usage) => ({ type: "assistant", message: { id, model, usage } });
  const file = fixture(t, [
    entry("m1", "claude-opus-5-5", {
      input_tokens: 1_000_000,
      cache_read_input_tokens: 1_000_000,
      cache_creation_input_tokens: 1_000_000,
      cache_creation: { ephemeral_5m_input_tokens: 400_000, ephemeral_1h_input_tokens: 600_000 },
      output_tokens: 1_000_000,
    }),
    entry("m2", "claude-haiku-5-5", {
      input_tokens: 1000,
      cache_read_input_tokens: 80000,
      cache_creation_input_tokens: 0,
      output_tokens: 1000,
    }),
    entry("m3", "claude-haiku-5-5", {
      input_tokens: 1000,
      cache_read_input_tokens: 120000,
      cache_creation_input_tokens: 0,
      output_tokens: 1000,
    }),
  ]);
  const result = parseNativeFixture("claude", file);
  assert.equal(result.pricing.status, "complete");
  // opus: 4 + 0.2 + 0.4*5 + 0.6*8 + 20 = 31.00
  // haiku m2 (<=100k): (1000*0.1 + 80000*0.01 + 1000*0.5)/1e6 = 0.0014
  // haiku m3 (>100k): (1000*0.5 + 120000*0.05 + 1000*2.5)/1e6 = 0.009
  assert.ok(Math.abs(result.totalCost - 31.0104) < 1e-10);
});

test("Codex forked session initial jump bills last_token_usage once instead of double counting parent total", (t) => {
  const file = fixture(t, [
    { type: "session_meta", payload: { id: "child-session", forked_from_id: "parent-session", cwd: "/tmp/proj" } },
    { type: "turn_context", payload: { model: "gpt-6.2-sol" } },
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 100000, cached_input_tokens: 90000, output_tokens: 5000, total_tokens: 105000 },
          last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, total_tokens: 1050 },
        },
      },
    },
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 101000, cached_input_tokens: 90800, output_tokens: 5050, total_tokens: 106050 },
          last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50, total_tokens: 1050 },
        },
      },
    },
  ]);
  const result = parseNativeFixture("codex", file);
  assert.equal(result.totalTokens, 2100);
  assert.equal(result.pricing.status, "complete");
  assert.ok(result.totalCost > 0);
});
