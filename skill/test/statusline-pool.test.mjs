import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  POOL_CACHE_SCHEMA, maybeRefreshPool, poolLine, poolLockPath, readPoolCache, refreshPoolCache, renderPoolLine, writePoolCache,
} from "../bin/statusline-pool.mjs";

const NOW = Date.UTC(2026, 11, 10, 22, 0, 0);
const SEC = NOW / 1000;
const H5 = 300;
const WEEK = 10080;

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), "pathos-slpool-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { PATHOS_MEMORY_HOME: dir, PATHOS_POOL_CONFIG: join(dir, "none", "accounts.json") };
}

const win = (usedPercent, windowMinutes, resetsAt) => ({ usedPercent, windowMinutes, ...(resetsAt ? { resetsAt } : {}) });

function fixture(extra = {}) {
  return {
    schema: POOL_CACHE_SCHEMA,
    refreshedAt: NOW - 30_000,
    accounts: [
      { tool: "claude", name: "b", loggedIn: true, quota: { primary: win(100, H5, SEC + 3 * 3600 + 1200), secondary: win(86, WEEK, SEC + 86400 * 3) } },
      { tool: "claude", name: "a", loggedIn: true, quota: { primary: win(47, H5, SEC + 3600), secondary: win(59, WEEK, SEC + 86400 * 2) } },
      { tool: "claude", name: "c", loggedIn: true, quota: null },
      { tool: "claude", name: "x", loggedIn: false, quota: null },
      { tool: "claude", name: "paga", loggedIn: true, paid: true, quota: null },
      { tool: "codex", name: "a", loggedIn: true, quota: { primary: win(12, H5), secondary: win(5, WEEK) } },
      { tool: "codex", name: "b", loggedIn: true, quota: { primary: win(3, H5), secondary: win(95, WEEK) } },
      { tool: "codex", name: "c", loggedIn: true, quota: null, exhaustedUntil: SEC + 1800 },
    ],
    agy: {
      gemini_5h: win(10, H5, SEC + 3600), gemini_weekly: win(96, WEEK, SEC + 86400),
      "3p_5h": win(20, H5, SEC + 3600), "3p_weekly": win(50, WEEK, SEC + 86400),
    },
    agyAt: NOW - 30_000,
    ...extra,
  };
}

test("pool line: exhausted, normal, unread, low and agy accounts", () => {
  const line = renderPoolLine(fixture(), { now: NOW, timeZone: "UTC" });
  assert.equal(line, "pool · claude/b ⛔ até 01:20 (sem 86%) · codex/c ⛔ até 22:30" +
    " · claude/a 5h 47% sem 59% · claude/c ? · codex a 12% b 95% ⚠ · agy gemini sem 96% ⚠ · agy claude sem 50%");
});

test("pool line: no cache, agy absent, old cache shows its age", () => {
  assert.equal(renderPoolLine(undefined, { now: NOW }), "pool · atualizando…");
  const noAgy = renderPoolLine(fixture({ agy: null }), { now: NOW, timeZone: "UTC" });
  assert.doesNotMatch(noAgy, /agy/);
  assert.doesNotMatch(noAgy, /há \d/);
  const old = renderPoolLine(fixture({ refreshedAt: NOW - 7 * 60_000 }), { now: NOW, timeZone: "UTC" });
  assert.match(old, / · há 7 min$/);
  assert.equal(renderPoolLine(fixture({ accounts: [], agy: null }), { now: NOW }), "pool · sem contas");
  assert.equal(renderPoolLine(fixture({ accounts: [], agy: null, error: "x" }), { now: NOW }), "pool · sem leitura");
});

test("two renders with a stale cache start exactly one refresh (lock)", (t) => {
  const env = folder(t);
  let spawned = 0;
  const spawnFn = () => { spawned += 1; };
  writePoolCache(fixture({ refreshedAt: NOW - 3 * 60_000 }), env);
  const cache = readPoolCache(env);
  assert.equal(maybeRefreshPool(cache, { env, now: NOW, spawnFn }), true);
  assert.equal(maybeRefreshPool(cache, { env, now: NOW, spawnFn }), false);
  assert.equal(spawned, 1);
  // A fresh cache never spawns; a dead worker's lock expires.
  assert.equal(maybeRefreshPool(fixture(), { env, now: NOW, spawnFn }), false);
  const old = (NOW - 120_000) / 1000;
  utimesSync(poolLockPath(env), old, old);
  assert.equal(maybeRefreshPool(cache, { env, now: NOW, spawnFn }), true);
  assert.equal(spawned, 2);
});

test("status line answers under 100 ms from the cache and never runs pool status inline", (t) => {
  const env = folder(t);
  writePoolCache(fixture({ refreshedAt: Date.now() - 3 * 60_000 }), env);
  const script = fileURLToPath(new URL("../bin/statusline.mjs", import.meta.url));
  const payload = JSON.stringify({ model: { display_name: "Sonnet 5.5" } });
  const run = () => spawnSync(process.execPath, [script], { input: payload, encoding: "utf8",
    env: { ...process.env, ...env, NO_COLOR: "1", PATHOS_STATUSLINE_REFRESH: "off" } });
  run();
  const started = process.hrtime.bigint();
  const result = run();
  const processMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\npool · claude\/b ⛔/);
  // In-process timing of the render itself (the child process adds Node startup).
  const t0 = performance.now();
  for (let i = 0; i < 10; i += 1) poolLine({ env: { ...env, PATHOS_STATUSLINE_REFRESH: "off" } });
  const renderMs = (performance.now() - t0) / 10;
  assert.ok(renderMs < 100, `render took ${renderMs} ms`);
  t.diagnostic(`render ${renderMs.toFixed(2)} ms; whole process ${processMs.toFixed(0)} ms`);
  // A stale cache with refresh on: the line returns before the worker finishes.
  let spawned = 0;
  poolLine({ env, now: Date.now(), spawnFn: () => { spawned += 1; } });
  assert.equal(spawned, 1);
  assert.equal(existsSync(poolLockPath(env)), true);
});

test("refresh worker writes the cache from pool status and omits a missing agy", async (t) => {
  const env = folder(t);
  const cache = await refreshPoolCache({ env, now: NOW, probeAgy: async () => null });
  assert.equal(cache.schema, POOL_CACHE_SCHEMA);
  assert.deepEqual(cache.accounts, []);
  assert.equal(cache.agy, null);
  assert.deepEqual(readPoolCache(env), cache);
  assert.equal(renderPoolLine(cache, { now: NOW }), "pool · sem contas");
});
