import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildUsageReport, formatUsageReport } from "../bin/usage-report.mjs";
import { poolUsageAccounts } from "../bin/usage-readers.mjs";

function box(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-economia-f1-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

function claudeLine(id, sessionId, timestamp, input, output) {
  return JSON.stringify({
    type: "assistant", timestamp, sessionId,
    message: { id, model: "claude-opus-5-5", usage: { input_tokens: input, output_tokens: output } },
  });
}

function codexRollout(sessionId, steps) {
  const rows = [
    JSON.stringify({ type: "session_meta", payload: { id: sessionId, cwd: "/work/alpha" } }),
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", service_tier: "default" } }),
  ];
  let total = 0;
  for (const [timestamp, tokens] of steps) {
    total += tokens;
    rows.push(JSON.stringify({
      type: "event_msg", timestamp,
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total },
          last_token_usage: { input_tokens: tokens, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: tokens },
        },
      },
    }));
  }
  return rows.join("\n") + "\n";
}

// Pool with Claude a/b, Codex a/b and one Claude account that never ran (no session folder).
function poolFixture(t) {
  const base = box(t);
  const home = (name) => join(base, name);
  const config = {
    schema: "pathos-pool-accounts-v1",
    claude: [{ name: "a", home: home("claude-a") }, { name: "b", home: home("claude-b") }, { name: "c", home: home("claude-c") }],
    codex: [{ name: "a", home: home("codex-a") }, { name: "b", home: home("codex-b") }],
  };
  const configPath = join(base, "accounts.json");
  writeFileSync(configPath, JSON.stringify(config));
  const env = {
    ...process.env,
    PATHOS_POOL_CONFIG: configPath,
    CLAUDE_CONFIG_DIR: home("claude-a"),
    CODEX_HOME: home("codex-a"),
  };

  // Claude A: main session plus an in-session subagent.
  const projA = join(home("claude-a"), "projects", "demo");
  mkdirSync(join(projA, "s1", "subagents"), { recursive: true });
  writeFileSync(join(projA, "s1.jsonl"), claudeLine("m1", "s1", "2026-12-09T12:00:00.000Z", 1000, 0) + "\n");
  writeFileSync(join(projA, "s1", "subagents", "agent-1.jsonl"), claudeLine("m2", "s1", "2026-12-09T12:05:00.000Z", 300, 0) + "\n");
  // Claude B: its own session plus a copy of A's main session (copySessionToAccount).
  const projB = join(home("claude-b"), "projects", "demo");
  mkdirSync(projB, { recursive: true });
  writeFileSync(join(projB, "s1.jsonl"), claudeLine("m1", "s1", "2026-12-09T12:00:00.000Z", 1000, 0) + "\n");
  writeFileSync(join(projB, "s2.jsonl"), claudeLine("m3", "s2", "2026-12-09T13:00:00.000Z", 500, 0) + "\n");

  // Codex: rollout started in A, copied to B and resumed there with one new event.
  const dayA = join(home("codex-a"), "sessions", "2026", "12", "09");
  const dayB = join(home("codex-b"), "sessions", "2026", "12", "09");
  mkdirSync(dayA, { recursive: true });
  mkdirSync(dayB, { recursive: true });
  const first = [["2026-12-09T14:00:00.000Z", 2000]];
  writeFileSync(join(dayA, "rollout-x1.jsonl"), codexRollout("x1", first));
  writeFileSync(join(dayB, "rollout-x1.jsonl"), codexRollout("x1", [...first, ["2026-12-09T15:00:00.000Z", 700]]));
  return { base, env };
}

test("pool accounts: every Claude and Codex home is read, one without folders is 'sem leitura'", (t) => {
  const { env } = poolFixture(t);
  const claude = poolUsageAccounts("claude", env);
  assert.deepEqual(claude.map((item) => [item.account, item.readable]), [["a", true], ["b", true], ["c", false]]);
  assert.deepEqual(poolUsageAccounts("codex", env).map((item) => item.account), ["a", "b"]);
});

test("a session copied from account A to B counts exactly once (Claude and Codex)", (t) => {
  const { env } = poolFixture(t);
  const report = buildUsageReport({ mode: "daily", since: "20261209", until: "20261209", timezone: "UTC", env });
  // Claude: 1000 (m1 once) + 300 (subagent) + 500 (B's own session).
  assert.equal(report.clients.claude.totalTokens, 1800);
  // Codex: 2000 once (copied) + 700 resumed in B.
  assert.equal(report.clients.codex.totalTokens, 2700);
  assert.equal(report.accounts["claude/a"].totalTokens, 1300);
  assert.equal(report.accounts["claude/b"].totalTokens, 500);
  assert.equal(report.accounts["codex/a"].totalTokens, 2000);
  assert.equal(report.accounts["codex/b"].totalTokens, 700);
  const sum = Object.values(report.accounts).reduce((acc, item) => acc + item.totalTokens, 0);
  assert.equal(sum, report.totals.totalTokens - (report.clients.antigravity?.totalTokens ?? 0));
});

test("usage report splits main session from in-session subagents per account", (t) => {
  const { env } = poolFixture(t);
  const report = buildUsageReport({ mode: "daily", clients: ["claude"], since: "20261209", until: "20261209", timezone: "UTC", env });
  assert.equal(report.accounts["claude/a"].principal.totalTokens, 1000);
  assert.equal(report.accounts["claude/a"].subagente.totalTokens, 300);
  assert.equal(report.accounts["claude/b"].subagente, null);
  assert.equal(report.agents.principal.totalTokens, 1500);
  assert.equal(report.agents.subagente.totalTokens, 300);
  assert.equal(report.accounts["claude/c"].status, "sem leitura");
  assert.equal(report.accounts["claude/c"].totalTokens, 0);
  const text = formatUsageReport(report);
  assert.match(text, /Por conta \(principal vs subagente\):/);
  assert.match(text, /claude\/a\s+lida\s+1\.300.*23,1%/);
  assert.match(text, /claude\/c\s+sem leitura/);
});

test("explicit roots keep the old single-home behaviour (no pool lookup)", (t) => {
  const { base, env } = poolFixture(t);
  const report = buildUsageReport({
    mode: "daily", clients: ["claude"], timezone: "UTC", env,
    roots: { claude: [join(base, "claude-b", "projects")] },
  });
  assert.equal(report.totals.totalTokens, 1500);
  assert.deepEqual(Object.keys(report.accounts), ["claude/-"]);
});

test("usage pace reads every pool account and marks one without a reading", async (t) => {
  const { readAccountPaces } = await import("../bin/usage-pace-cli.mjs");
  const { env } = poolFixture(t);
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const quotaFor = (client, home) => home.endsWith("claude-a")
    ? { quota: { secondary: { usedPercent: 82, windowMinutes: 10080, resetsAt: now / 1000 + 2 * 86400 } } }
    : null;
  const rows = await readAccountPaces(["claude", "codex"], { now, env, readQuotaFn: quotaFor });
  assert.deepEqual(rows.map((row) => [`${row.client}/${row.account}`, row.status]), [
    ["claude/a", "lida"], ["claude/b", "sem leitura"], ["claude/c", "sem leitura"], ["codex/a", "sem leitura"], ["codex/b", "sem leitura"],
  ]);
  assert.equal(rows[0].windows[0].label, "sem");
  assert.ok(Number.isFinite(rows[0].windows[0].pace));
});
