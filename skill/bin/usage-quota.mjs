import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// The client-wide cache keeps the last reading for usage reports. Claude also caches by account directory.
const CLIENTS = ["claude", "codex", "antigravity"];
const FRESH_MS = 30 * 60 * 1000;
const WINDOWS = { five_hour: 300, seven_day: 10080, seven_day_opus: 10080, seven_day_sonnet: 10080 };
const AGY_WINDOWS = { "5h": 300, weekly: 10080 };
const BASE_NAMES = new Set(["", "primary", "secondary", "five_hour", "seven_day"]);

const percent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, 100) : undefined;

export function quotaHome(env = process.env) {
  return join(resolve(env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory")), "quota");
}

function claudeConfigDir(configDir, env) {
  return resolve(configDir || env.CLAUDE_CONFIG_DIR || join(env.USERPROFILE || env.HOME || homedir(), ".claude"));
}

function claudeAccountQuotaFile(configDir, env) {
  const dir = claudeConfigDir(configDir, env);
  const normalized = process.platform === "win32" ? dir.toLowerCase() : dir;
  const id = createHash("sha1").update(normalized).digest("hex").slice(0, 12);
  return join(quotaHome(env), `claude@${id}.json`);
}

// Seconds since the epoch; Claude sends seconds, some builds send ISO strings.
export function resetSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value > 1e11 ? value / 1000 : value);
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.round(parsed / 1000);
  }
}

// Claude Code status line payload -> the shape Codex rollouts already use: { name: { usedPercent, windowMinutes, resetsAt } }.
export function claudeQuota(payload, now = Date.now()) {
  const limits = payload?.rate_limits;
  if (!limits || typeof limits !== "object") return undefined;
  const quota = {};
  for (const [name, minutes] of Object.entries(WINDOWS)) {
    const entry = limits[name];
    const usedPercent = percent(entry?.used_percentage);
    if (usedPercent === undefined) continue;
    const resetsAt = resetSeconds(entry.resets_at);
    quota[name] = { usedPercent, windowMinutes: minutes, ...(resetsAt ? { resetsAt } : {}), observedAt: Math.round(now / 1000) };
  }
  return Object.keys(quota).length ? quota : undefined;
}

// Claude Code omits native limits until the first model response. For file-backed
// OAuth profiles, read the same first-party usage service as the native /usage pane.
export async function refreshClaudeQuota({ env = process.env, now = Date.now(), fetchUsage = fetch } = {}) {
  if (env.PATHOS_STATUSLINE_REFRESH === "off" || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN ||
      env.ANTHROPIC_BASE_URL || env.CLAUDE_CODE_OAUTH_TOKEN || env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR ||
      env.CLAUDE_CODE_USE_BEDROCK === "1" || env.CLAUDE_CODE_USE_VERTEX === "1" ||
      env.CLAUDE_CODE_USE_FOUNDRY === "1") return undefined;
  try {
    const credentials = JSON.parse(readFileSync(join(claudeConfigDir(undefined, env), ".credentials.json"), "utf8"));
    const oauth = credentials?.claudeAiOauth;
    if (typeof oauth?.accessToken !== "string" || !oauth.accessToken || oauth.expiresAt <= now) return undefined;

    // Bound concurrent calls and retries after failures, independently for each account.
    const marker = claudeAccountQuotaFile(undefined, env) + ".refresh";
    mkdirSync(quotaHome(env), { recursive: true, mode: 0o700 });
    const previous = statSync(marker, { throwIfNoEntry: false });
    if (previous && now - previous.mtimeMs < 60_000) return undefined;
    if (previous) {
      try { unlinkSync(marker); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    writeFileSync(marker, "", { flag: "wx", mode: 0o600 });

    const response = await fetchUsage("https://api.anthropic.com/api/oauth/usage", {
      headers: { Authorization: "Bearer " + oauth.accessToken, "anthropic-beta": "oauth-2025-04-20" },
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return undefined;
    const usage = await response.json();
    const rate_limits = Object.fromEntries(Object.keys(WINDOWS).map((name) => [name, {
      used_percentage: usage?.[name]?.utilization, resets_at: usage?.[name]?.resets_at,
    }]));
    return claudeQuota({ rate_limits }, now);
  } catch {
    return undefined;
  }
}

// Antigravity (`agy quota --raw`) -> { name: { usedPercent, windowMinutes, resetsAt?, observedAt } }.
export function antigravityQuota(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return undefined;
  const groups = (raw.response && typeof raw.response === "object" ? raw.response : raw)?.groups;
  if (!Array.isArray(groups)) return undefined;
  const quota = {};
  const observedAt = Math.round(now / 1000);
  for (const group of groups) {
    if (!group || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (!bucket || typeof bucket !== "object") continue;
      if (typeof bucket.bucketId !== "string" || !bucket.bucketId) continue;
      const windowMinutes = AGY_WINDOWS[bucket.window];
      if (!windowMinutes) continue;
      // Protobuf JSON omits zero values: a missing fraction means the bucket is exhausted, not unknown.
      const remaining = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction : 0;
      const usedPercent = Math.min(100, Math.max(0, Math.round((1 - remaining) * 1000) / 10)) || 0;
      const resetsAt = resetSeconds(bucket.resetTime);
      quota[bucket.bucketId.replace(/-/g, "_")] = {
        usedPercent,
        windowMinutes,
        ...(resetsAt ? { resetsAt } : {}),
        observedAt,
      };
    }
  }
  return Object.keys(quota).length ? quota : undefined;
}

export function saveQuota(client, quota, env = process.env) {
  if (!CLIENTS.includes(client) || !quota) return false;
  const folder = quotaHome(env);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const files = [join(folder, client + ".json")];
  if (client === "claude") files.push(claudeAccountQuotaFile(undefined, env));
  const content = JSON.stringify(quota);
  for (const file of files) {
    const temp = file + "." + process.pid + ".tmp";
    writeFileSync(temp, content, { mode: 0o600 });
    renameSync(temp, file);
  }
  return true;
}

function readQuotaFile(file) {
  try {
    const quota = JSON.parse(readFileSync(file, "utf8"));
    return quota && typeof quota === "object" ? quota : undefined;
  } catch {
    return undefined;
  }
}

export function readClaudeAccountQuota(configDir, env = process.env) {
  return readQuotaFile(claudeAccountQuotaFile(configDir, env));
}

export function loadQuota(client, now = Date.now(), freshMs = FRESH_MS, { account = false, env = process.env } = {}) {
  if (!CLIENTS.includes(client)) return undefined;
  const quota = client === "claude" && account
    ? readClaudeAccountQuota(undefined, env)
    : readQuotaFile(join(quotaHome(env), client + ".json"));
  const fresh = Object.fromEntries(Object.entries(quota ?? {}).filter(([, entry]) =>
    percent(entry?.usedPercent) !== undefined && Number.isFinite(entry.observedAt) &&
    now - entry.observedAt * 1000 <= freshMs &&
    // A window that already reset says nothing about the new one.
    !(Number.isFinite(entry.resetsAt) && entry.resetsAt * 1000 <= now)));
  return Object.keys(fresh).length ? fresh : undefined;
}

// Short labels shared by the status line, the per-response line and the dashboard.
export function windowLabel(entry, name = "") {
  const base = entry?.windowMinutes === 300 ? "5h"
    : entry?.windowMinutes === 10080 ? "sem"
    : Number.isFinite(entry?.windowMinutes)
      ? (entry.windowMinutes >= 1440 ? Math.round(entry.windowMinutes / 1440) + "d" : Math.round(entry.windowMinutes / 60) + "h")
      : "";
  if (!base) return name || "cota";
  if (name.endsWith("_opus")) return base + "·opus";
  if (name.endsWith("_sonnet")) return base + "·sonnet";
  const scoped = name.match(/^(.+)_(?:5h|weekly)$/);
  if (scoped) return base + "·" + scoped[1];
  return BASE_NAMES.has(name) ? base : base + "·" + name;
}

export function quotaLine(quota, now = Date.now(), timeZone) {
  return quotaEntries(quota).map(([name, entry]) => {
    const reset = resetLabel(entry.resetsAt, now, timeZone);
    return windowLabel(entry, name) + " " + Math.round(entry.usedPercent) + "%" + (reset ? " até " + reset : "");
  }).join(" · ");
}

export function resetLabel(resetsAt, now = Date.now(), timeZone) {
  if (!Number.isFinite(resetsAt)) return "";
  const date = new Date(resetsAt * 1000);
  const options = { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) };
  const sameDay = date.getTime() - now < 20 * 3600 * 1000;
  return sameDay ? date.toLocaleTimeString("pt-BR", options)
    : date.toLocaleDateString("pt-BR", { weekday: "short", ...(timeZone ? { timeZone } : {}) }).replace(".", "") + " " +
      date.toLocaleTimeString("pt-BR", options);
}

// Main windows first (5h, then weekly), model-scoped weekly last.
export function quotaEntries(quota) {
  const order = (name, entry) => (entry.windowMinutes ?? 1e9) + (/_(opus|sonnet)$/.test(name) ? 1 : 0);
  return Object.entries(quota ?? {}).filter(([, entry]) => percent(entry?.usedPercent) !== undefined)
    .sort(([a, x], [b, y]) => order(a, x) - order(b, y));
}

// Estimated share when the session has calibrated the window, else the whole points the client reported.
function spentLabel(entry) {
  if (Number.isFinite(entry.estimate)) return "≈" + (entry.estimate < 0.01 ? "<0,01"
    : entry.estimate.toLocaleString("pt-BR", { maximumFractionDigits: 2 })) + "%";
  return entry.points > 0 ? "+" + entry.points + "%" : "<1%";
}

const count = (value) => Number.isFinite(value) ? Math.round(value).toLocaleString("pt-BR") : "—";

// One visible line per answer, built from a `usage sample` result: delta first, then context, then plan quota.
export function responseLine(sample, now = Date.now()) {
  const metric = sample?.metric;
  if (!metric || !Number.isFinite(metric.totalTokens)) return "";
  const delta = sample.delta;
  if (sample.unchanged || (delta && !delta.totalTokens)) return "";
  const parts = [];
  const cost = quotaEntries(metric.quota).filter(([name]) => delta?.quota?.[name])
    .map(([name, entry]) => windowLabel(entry, name) + " " + spentLabel(delta.quota[name]));
  if (cost.length) parts.push("custo " + cost.join(" · "));
  if (delta) {
    const detail = [
      Number.isFinite(delta.cacheReadTokens) ? "cache lido " + count(delta.cacheReadTokens) : "",
      Number.isFinite(delta.outputTokens) ? "saída " + count(delta.outputTokens) : "",
    ].filter(Boolean).join(" · ");
    parts.push("Δ " + count(delta.totalTokens) + " tok desde a última leitura" + (detail ? " (" + detail + ")" : "") +
      (Number.isFinite(delta.estimatedUsd) ? " · ≈US$ " + delta.estimatedUsd.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " equiv. API" : ""));
  } else {
    parts.push((sample.counterReset ? "contador reiniciado: " : "primeira leitura: ") + count(metric.totalTokens) + " tok na sessão");
  }
  const context = metric.context ?? {};
  if (Number.isFinite(context.inputTokens)) {
    parts.push("ctx " + count(context.inputTokens) + (context.windowTokens ? "/" + count(context.windowTokens) +
      " (" + Math.round(context.inputTokens / context.windowTokens * 100) + "%)" : ""));
  }
  const summary = quotaLine(metric.quota, now);
  parts.push(summary ? "cota " + summary : "cota indisponível");
  return "PATHOS · " + parts.join(" · ");
}

// Headless `claude -p --output-format stream-json` emits rate_limit_event lines; this turns one into a quota.
export function claudeQuotaFromRateLimitEvent(event, now = Date.now()) {
  const windows = event?.rate_limit_info?.unifiedWindows;
  if (!windows || typeof windows !== "object") return undefined;
  const quota = {};
  for (const [name, minutes] of Object.entries(WINDOWS)) {
    const entry = windows[name];
    if (!entry || !Number.isFinite(entry.utilization)) continue;
    const resetsAt = resetSeconds(entry.resetsAt);
    quota[name] = { usedPercent: Math.round(entry.utilization * 1000) / 10, windowMinutes: minutes, ...(resetsAt ? { resetsAt } : {}), observedAt: Math.round(now / 1000) };
  }
  return Object.keys(quota).length ? quota : undefined;
}

// Writes only the per-account file, so a pool account never overwrites the main session's claude.json.
export function saveClaudeAccountQuota(configDir, quota, env = process.env) {
  if (!quota) return false;
  mkdirSync(quotaHome(env), { recursive: true, mode: 0o700 });
  const file = claudeAccountQuotaFile(configDir, env);
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(quota), { mode: 0o600 });
  renameSync(temp, file);
  return true;
}
