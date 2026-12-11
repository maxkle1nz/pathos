import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resetLabel, windowLabel } from "./usage-quota.mjs";

// Line 2 of the status line: the whole pool from a JSON cache.
// The status line only READS the cache; a detached worker refreshes it, guarded by a lock.

export const POOL_CACHE_SCHEMA = "pathos-statusline-pool-v1";
export const REFRESH_AFTER_MS = 2 * 60_000;
export const SHOW_AGE_AFTER_MS = 5 * 60_000;
export const LOCK_STALE_MS = 90_000;
export const AGY_REFRESH_MS = 10 * 60_000;
const LOW_REMAINING = 10;

export function poolCacheDir(env = process.env) {
  return join(resolve(env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory")), "statusline");
}
export const poolCachePath = (env = process.env) => join(poolCacheDir(env), "pool.json");
export const poolLockPath = (env = process.env) => join(poolCacheDir(env), "pool.lock");

export function readPoolCache(env = process.env) {
  try {
    const cache = JSON.parse(readFileSync(poolCachePath(env), "utf8"));
    return cache?.schema === POOL_CACHE_SCHEMA && Number.isFinite(cache.refreshedAt) ? cache : undefined;
  } catch {
    return undefined;
  }
}

export function writePoolCache(cache, env = process.env) {
  mkdirSync(poolCacheDir(env), { recursive: true });
  const file = poolCachePath(env);
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(cache));
  renameSync(temp, file);
}

// Exclusive create: two status lines at once start one refresh. A lock older than LOCK_STALE_MS is a dead worker.
export function acquireRefreshLock(env = process.env, now = Date.now()) {
  const lock = poolLockPath(env);
  mkdirSync(poolCacheDir(env), { recursive: true });
  try {
    const age = now - statSync(lock).mtimeMs;
    if (age < LOCK_STALE_MS) return false;
    rmSync(lock, { force: true });
  } catch { /* no lock yet */ }
  try {
    closeSync(openSync(lock, "wx"));
    return true;
  } catch {
    return false;
  }
}

export function releaseRefreshLock(env = process.env) {
  rmSync(poolLockPath(env), { force: true });
}

function spawnWorker(env) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url), "refresh"], {
    detached: true, stdio: "ignore", windowsHide: true, env,
  });
  child.unref();
}

// Called on every render. Never waits for the refresh.
export function maybeRefreshPool(cache, { env = process.env, now = Date.now(), spawnFn = spawnWorker } = {}) {
  if (env.PATHOS_STATUSLINE_REFRESH === "off") return false;
  if (cache && now - cache.refreshedAt <= REFRESH_AFTER_MS) return false;
  if (!acquireRefreshLock(env, now)) return false;
  try {
    spawnFn(env);
    return true;
  } catch {
    releaseRefreshLock(env);
    return false;
  }
}

// --- render -------------------------------------------------------------

const pct = (value) => Math.round(value) + "%";
const valid = (entry) => Number.isFinite(entry?.usedPercent);

function windowsOf(quota) {
  return Object.entries(quota ?? {}).filter(([, entry]) => valid(entry))
    .sort(([, a], [, b]) => (a.windowMinutes ?? 1e9) - (b.windowMinutes ?? 1e9));
}

function shortWindow(entry, name) {
  return windowLabel(entry, ["primary", "secondary"].includes(name) ? "" : name).replace(/·.*$/, "");
}

function ageLabel(ms) {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? "há " + minutes + " min" : "há " + Math.floor(minutes / 60) + " h";
}

function accountView(acc, nowSec) {
  const windows = windowsOf(acc.quota);
  const full = windows.filter(([, entry]) => entry.usedPercent >= 100);
  const max = windows.length ? Math.max(...windows.map(([, entry]) => entry.usedPercent)) : null;
  const blocked = Number.isFinite(acc.exhaustedUntil) && acc.exhaustedUntil > nowSec;
  const overTeto = acc.tool === "codex" && Number.isFinite(acc.teto) && max !== null && max >= acc.teto;
  if (blocked || full.length || overTeto) {
    const resets = full.map(([, entry]) => entry.resetsAt).filter(Number.isFinite);
    const until = blocked ? acc.exhaustedUntil : resets.length ? Math.max(...resets) : undefined;
    const rest = windows.filter(([, entry]) => entry.usedPercent < 100);
    return { exhausted: true, until, rest };
  }
  return { exhausted: false, windows, max, low: max !== null && 100 - max < LOW_REMAINING };
}

export function renderPoolLine(cache, { now = Date.now(), timeZone } = {}) {
  if (!cache) return "pool · atualizando…";
  const nowSec = now / 1000;
  const parts = ["pool"];
  const accounts = (cache.accounts ?? []).filter((acc) => acc.loggedIn && !acc.paid);
  const groups = { claude: [], codex: [] };
  for (const acc of accounts) {
    const view = accountView(acc, nowSec);
    const id = acc.tool + "/" + acc.name;
    if (view.exhausted) {
      const reset = Number.isFinite(view.until) ? resetLabel(view.until, now, timeZone) : "";
      const rest = view.rest.map(([name, entry]) => shortWindow(entry, name) + " " + pct(entry.usedPercent)).join(" ");
      parts.push(id + " ⛔" + (reset ? " até " + reset : "") + (rest ? " (" + rest + ")" : ""));
    } else if (acc.tool === "codex") {
      groups.codex.push(acc.name + " " + (view.max === null ? "?" : pct(view.max) + (view.low ? " ⚠" : "")));
    } else {
      const text = view.windows.length
        ? view.windows.map(([name, entry]) => shortWindow(entry, name) + " " + pct(entry.usedPercent)).join(" ")
        : "?";
      groups.claude.push(id + " " + text + (view.low ? " ⚠" : ""));
    }
  }
  parts.push(...groups.claude);
  if (groups.codex.length) parts.push("codex " + groups.codex.join(" "));
  for (const [label, prefix] of [["gemini", "gemini"], ["claude", "3p"]]) {
    const windows = windowsOf(cache.agy).filter(([name]) => name.startsWith(prefix + "_"))
      .filter(([, entry]) => !(Number.isFinite(entry.resetsAt) && entry.resetsAt <= nowSec));
    if (!windows.length) continue;
    const [name, tight] = windows.reduce((a, b) => b[1].usedPercent > a[1].usedPercent ? b : a);
    const low = 100 - tight.usedPercent < LOW_REMAINING;
    parts.push("agy " + label + " " + shortWindow(tight, name) + " " + pct(tight.usedPercent) + (low ? " ⚠" : ""));
  }
  if (parts.length === 1) parts.push(cache.error ? "sem leitura" : "sem contas");
  const age = now - cache.refreshedAt;
  if (age > SHOW_AGE_AFTER_MS) parts.push(ageLabel(age));
  return parts.join(" · ");
}

// Status line entry point: read, maybe kick a refresh, render. No pool code is loaded here.
export function poolLine({ env = process.env, now = Date.now(), timeZone, spawnFn } = {}) {
  const cache = readPoolCache(env);
  try { maybeRefreshPool(cache, { env, now, spawnFn }); } catch { /* the line still renders */ }
  return renderPoolLine(cache, { now, timeZone });
}

// --- refresh worker (runs detached) --------------------------------------

export async function refreshPoolCache({ env = process.env, now = Date.now(), probeAgy } = {}) {
  const { collectPoolStatus } = await import("./pool.mjs");
  const previous = readPoolCache(env);
  let accounts = previous?.accounts ?? [];
  let error = null;
  try {
    const report = collectPoolStatus({ env, nowMs: now, quotaOptions: { ignoreExpired: true, tailBytes: 256 * 1024 } });
    accounts = report.accounts.map((acc) => ({
      tool: acc.tool, name: acc.name, loggedIn: acc.loggedIn, paid: acc.paid, manual: acc.manual,
      teto: acc.teto, quota: acc.quota, exhaustedUntil: acc.exhaustedUntil,
    }));
  } catch (err) {
    error = String(err?.message ?? err).slice(0, 200);
  }
  let agy = previous?.agy ?? null;
  let agyAt = previous?.agyAt ?? 0;
  if (now - agyAt > AGY_REFRESH_MS) {
    try {
      const { antigravityQuota, loadQuota } = await import("./usage-quota.mjs");
      let raw = null;
      if (probeAgy) raw = await probeAgy();
      else {
        const { probeAntigravityQuota } = await import("./panorama-model.mjs");
        raw = (await probeAntigravityQuota({ cwd: process.cwd() })).raw;
      }
      agy = (raw && antigravityQuota(raw, now)) ?? loadQuota("antigravity", now, undefined, { env }) ?? null;
    } catch {
      agy = null;
    }
    agyAt = now;
  }
  const cache = { schema: POOL_CACHE_SCHEMA, refreshedAt: now, accounts, agy, agyAt, ...(error ? { error } : {}) };
  writePoolCache(cache, env);
  return cache;
}

if (/statusline-pool\.mjs$/.test(process.argv[1] ?? "") && process.argv[2] === "refresh") {
  refreshPoolCache().catch(() => {}).finally(() => releaseRefreshLock());
}
