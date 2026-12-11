import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import * as zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { loadRatesCatalog, normalizeModelName, priceUsageEvent, UNPRICED_LABEL } from "../bin/usage-prices.mjs";
import { buildUsageReport, formatUsageReport, localDateKey, localWeekKey, REPORT_SCHEMA } from "../bin/usage-report.mjs";

const CLI = resolve(fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url)));

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function protoField(fieldNum, wireType, payload) {
  const key = encodeVarint((fieldNum << 3) | wireType);
  if (wireType === 0) return Buffer.concat([key, encodeVarint(payload)]);
  return Buffer.concat([key, encodeVarint(payload.length), payload]);
}

function encodeAntigravityStep({ epochSec, modelEnum, input, cacheRead, output, thinking }) {
  const ts = protoField(1, 0, epochSec);
  const usage = Buffer.concat([
    protoField(1, 0, modelEnum),
    protoField(2, 0, input),
    protoField(3, 0, output + thinking),
    protoField(5, 0, cacheRead),
    protoField(9, 0, thinking),
    protoField(10, 0, output),
  ]);
  return Buffer.concat([protoField(1, 2, ts), protoField(9, 2, usage)]);
}

function tempTree(t) {
  const root = mkdtempSync(join(tmpdir(), "pathos-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Bundled pricing handles effort suffixes, unpriced explicit status, long-context opt-in, and PATHOS_USAGE_RATES", (t) => {
  const catalog = loadRatesCatalog();
  assert.equal(normalizeModelName("antigravity", "gemini-4-hydrogen-high"), "gemini-4-hydrogen");

  // Antigravity visible + thinking output both billed at output rate.
  const anti = priceUsageEvent("antigravity", {
    model: "gemini-4-hydrogen-high",
    inputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    outputTokens: 600_000,
    reasoningOutputTokens: 400_000,
  }, catalog);
  assert.equal(anti.unpriced, false);
  // 1.5 + 0.075 + 7.5 = 9.075
  assert.ok(Math.abs(anti.costUsd - 9.075) < 1e-10);

  // Unknown or explicitly tiered-unpriced model MUST return unpriced: true, NEVER 0.
  const unpriced = priceUsageEvent("antigravity", {
    model: "gemini-4-hydrogen-tiered-high",
    inputTokens: 1000,
    outputTokens: 500,
  }, catalog);
  assert.equal(unpriced.unpriced, true);
  assert.equal(unpriced.costUsd, undefined);

  // gpt-5.2-codex > 272k does NOT trigger 2x long-context multiplier; gpt-6.2-sol DOES.
  const codex52 = priceUsageEvent("codex", {
    model: "gpt-5.2-codex",
    rawInputTokens: 300_000,
    cacheReadTokens: 0,
    outputTokens: 100_000,
  }, catalog);
  assert.equal(codex52.longContextApplied, false);
  assert.ok(Math.abs(codex52.costUsd - (0.3 * 1.75 + 0.1 * 14)) < 1e-10);

  // Custom PATHOS_USAGE_RATES override works cleanly.
  const dir = tempTree(t);
  const overridePath = join(dir, "custom-rates.json");
  writeFileSync(overridePath, JSON.stringify({
    claude: { "claude-custom": { inputTokens: 10, cacheReadTokens: 1, cacheCreationTokens: 12, outputTokens: 50 } },
  }));
  const customCatalog = loadRatesCatalog(overridePath);
  const custom = priceUsageEvent("claude", { model: "claude-custom", inputTokens: 1_000_000, outputTokens: 100_000 }, customCatalog);
  assert.equal(custom.unpriced, false);
  assert.ok(Math.abs(custom.costUsd - 15) < 1e-10);
});

test("Multi-client readers & report engine aggregate daily, weekly, monthly, session, and blocks across synthetic fixtures", (t) => {
  const root = tempTree(t);
  const claudeRoot = join(root, "claude-projects", "proj-a");
  const claudeSub = join(claudeRoot, "sess-c1", "subagents");
  const codexRoot = join(root, "codex-sessions", "2026", "12");
  const antiConv = join(root, "antigravity", "conversations");
  const antiBrain = join(root, "antigravity", "brain", "sess-a2");
  mkdirSync(claudeSub, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });
  mkdirSync(antiConv, { recursive: true });
  mkdirSync(antiBrain, { recursive: true });

  // Claude main + subagent + deduplicated streaming chunk + <synthetic> ignored
  writeFileSync(join(claudeRoot, "sess-c1.jsonl"), [
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-06T22:00:00.000Z", // 19:00 BRT (2026-12-06)
      sessionId: "sess-c1",
      cwd: "/work/alpha",
      message: { id: "mc1", model: "claude-opus-5-5", usage: { input_tokens: 1000, cache_read_input_tokens: 10000, output_tokens: 200 } },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-06T22:00:01.000Z",
      sessionId: "sess-c1",
      cwd: "/work/alpha",
      message: { id: "mc1", model: "claude-opus-5-5", usage: { input_tokens: 1000, cache_read_input_tokens: 10000, output_tokens: 500 } },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-06T22:05:00.000Z",
      sessionId: "sess-c1",
      message: { id: "msynth", model: "<synthetic>", usage: { input_tokens: 99999, output_tokens: 99999 } },
    }),
  ].join("\n") + "\n");

  writeFileSync(join(claudeSub, "agent-1.jsonl"), JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T02:30:00.000Z", // 23:30 BRT on 2026-12-06!
    sessionId: "sess-c1",
    cwd: "/work/alpha",
    message: { id: "mc2", model: "claude-haiku-5-5", usage: { input_tokens: 500, cache_read_input_tokens: 2000, output_tokens: 100 } },
  }) + "\n");

  // Codex regular .jsonl AND zstd-compressed .jsonl.zst
  const codexRows = [
    JSON.stringify({ type: "session_meta", payload: { id: "sess-x1", cwd: "/work/alpha" } }),
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", service_tier: "default" } }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-07T04:00:00.000Z", // 01:00 BRT on 2026-12-07
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 500, reasoning_output_tokens: 100, total_tokens: 10500 },
          last_token_usage: { input_tokens: 10000, cached_input_tokens: 8000, output_tokens: 500, reasoning_output_tokens: 100, total_tokens: 10500 },
        },
      },
    }),
  ].join("\n") + "\n";
  writeFileSync(join(codexRoot, "rollout-x1.jsonl"), codexRows);

  const zstRows = [
    JSON.stringify({ type: "session_meta", payload: { id: "sess-x2", cwd: "/work/beta" } }),
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-6-luna", service_tier: "default" } }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-12-07T15:00:00.000Z", // 12:00 BRT on 2026-12-07
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 50000, cached_input_tokens: 40000, output_tokens: 2000, total_tokens: 52000 },
          last_token_usage: { input_tokens: 50000, cached_input_tokens: 40000, output_tokens: 2000, total_tokens: 52000 },
        },
      },
    }),
  ].join("\n") + "\n";
  writeFileSync(join(codexRoot, "rollout-x2.jsonl.zst"), zlib.zstdCompressSync(Buffer.from(zstRows)));

  // Antigravity SQLite DB (with priced + unpriced step) AND transcript-only fallback session
  const db = new DatabaseSync(join(antiConv, "sess-a1.db"));
  db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);");
  const ins = db.prepare("INSERT INTO steps (idx, metadata) VALUES (?, ?)");
  ins.run(0, encodeAntigravityStep({
    epochSec: Math.floor(Date.parse("2026-12-07T15:30:00.000Z") / 1000),
    modelEnum: 1461, // gemini-4-hydrogen-high
    input: 2000,
    cacheRead: 8000,
    output: 300,
    thinking: 200,
  }));
  ins.run(1, encodeAntigravityStep({
    epochSec: Math.floor(Date.parse("2026-12-07T15:35:00.000Z") / 1000),
    modelEnum: 1530, // gemini-4-hydrogen-tiered-high (unpriced -> sem tarifa!)
    input: 1000,
    cacheRead: 0,
    output: 100,
    thinking: 50,
  }));
  db.close();

  writeFileSync(join(antiBrain, "transcript.jsonl"), JSON.stringify({
    step_index: 0,
    timestamp: "2026-12-07T16:00:00.000Z",
    model: "gemini-3.8-flash-medium",
    input_tokens: 4000,
    cache_read_tokens: 1000,
    output_tokens: 200,
    thinking_tokens: 50,
  }) + "\n");

  const roots = {
    claude: [join(root, "claude-projects")],
    codex: [join(root, "codex-sessions")],
    antigravity: [join(root, "antigravity")],
  };

  // Daily report (America/Sao_Paulo puts 2026-12-07T02:30Z on 2026-12-06!)
  const daily = buildUsageReport({ mode: "daily", timezone: "America/Sao_Paulo", roots });
  assert.equal(daily.schema, REPORT_SCHEMA);
  assert.equal(daily.rows.length, 2);
  assert.equal(daily.rows[0].date, "2026-12-06");
  assert.equal(daily.rows[0].totalTokens, 11500 + 2600);
  assert.equal(daily.rows[0].costStatus, "complete");
  assert.equal(daily.rows[1].date, "2026-12-07");
  assert.equal(daily.rows[1].costStatus, "partial");
  assert.deepEqual(daily.unpricedModels, ["gemini-4-hydrogen-tiered-high"]);
  assert.equal(daily.totals.costUsd, null);
  assert.ok(daily.totals.coveredUsd > 0);
  assert.match(formatUsageReport(daily), new RegExp(UNPRICED_LABEL));

  // Weekly report (2026-12-06 is Sunday)
  const weekly = buildUsageReport({ mode: "weekly", timezone: "America/Sao_Paulo", roots });
  assert.equal(weekly.rows.length, 1);
  assert.equal(weekly.rows[0].week, localWeekKey(Date.parse("2026-12-07T15:00:00Z"), "America/Sao_Paulo"));
  assert.equal(weekly.rows[0].week, "2026-12-06");

  // Monthly report
  const monthly = buildUsageReport({ mode: "monthly", timezone: "America/Sao_Paulo", roots });
  assert.equal(monthly.rows.length, 1);
  assert.equal(monthly.rows[0].month, "2026-12");

  // Session report filtered by client & --last
  const sessions = buildUsageReport({ mode: "session", clients: ["codex"], last: 1, roots });
  assert.equal(sessions.rows.length, 1);
  assert.equal(sessions.rows[0].sessionId, "sess-x2");

  // Blocks report (--blocks --active --session-length 5)
  const now = Date.parse("2026-12-07T16:30:00.000Z");
  const blocks = buildUsageReport({ mode: "blocks", sessionLength: 5, active: true, now, roots });
  assert.equal(blocks.rows.length, 1);
  assert.equal(blocks.rows[0].isActive, true);
  assert.ok(blocks.rows[0].projection.totalTokens > 0);

  // Date filter (--since 20261207 --until 20261207) excludes 2026-12-06 BRT events
  const filtered = buildUsageReport({ mode: "daily", since: "20261207", until: "20261207", timezone: "America/Sao_Paulo", roots });
  assert.equal(filtered.rows.length, 1);
  assert.equal(filtered.rows[0].date, "2026-12-07");
  assert.equal(localDateKey(Date.parse("2026-12-07T02:30:00.000Z"), "America/Sao_Paulo"), "2026-12-06");
});

test("CLI runs usage report --daily --json cleanly without breaking bare SQLite usage report", (t) => {
  const box = tempTree(t);
  const claudeRoot = join(box, "claude");
  const claudeProj = join(claudeRoot, "projects", "demo");
  const codexHome = join(box, "codex");
  const memoryHome = join(box, "memory");
  mkdirSync(claudeProj, { recursive: true });
  mkdirSync(join(codexHome, "sessions"), { recursive: true });
  mkdirSync(memoryHome, { recursive: true });

  writeFileSync(join(claudeProj, "s1.jsonl"), JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T12:00:00.000Z",
    sessionId: "s1",
    message: { id: "m1", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 500 } },
  }) + "\n");

  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: claudeRoot,
    CODEX_HOME: codexHome,
    PATHOS_MEMORY_HOME: memoryHome,
    PATHOS_POOL_CONFIG: join(box, "no-pool.json"),
    NO_COLOR: "1",
  };

  const cliOut = execFileSync(process.execPath, ["--no-warnings", CLI, "usage", "report", "--daily", "--client", "claude", "--json"], {
    cwd: box,
    env,
    encoding: "utf8",
  });
  const parsed = JSON.parse(cliOut);
  assert.equal(parsed.schema, REPORT_SCHEMA);
  assert.equal(parsed.totals.totalTokens, 1500);
  assert.ok(Math.abs(parsed.totals.costUsd - 0.007) < 1e-10);

  // Bare `pathos usage report` still works against SQLite (returns array, fails cleanly if unenrolled).
  execFileSync(process.execPath, [CLI, "memory", "init", "demo"], { cwd: box, env, encoding: "utf8" });
  const legacyOut = execFileSync(process.execPath, [CLI, "usage", "report"], { cwd: box, env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(legacyOut), []);
});
