import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Plan quota is account-wide, so the last reading from any session of a client is valid for every session
// of that client. The cache stays local, next to the PATHOS memory, and holds percentages only.
const CLIENTS = ["claude", "codex", "antigravity"];
const FRESH_MS = 30 * 60 * 1000;
const WINDOWS = { five_hour: 300, seven_day: 10080, seven_day_opus: 10080, seven_day_sonnet: 10080 };

const percent = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, 100) : undefined;

export function quotaHome() {
  return join(resolve(process.env.PATHOS_MEMORY_HOME || join(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory")), "quota");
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

export function saveQuota(client, quota) {
  if (!CLIENTS.includes(client) || !quota) return false;
  const folder = quotaHome();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, client + ".json");
  const temp = file + "." + process.pid + ".tmp";
  writeFileSync(temp, JSON.stringify(quota), { mode: 0o600 });
  renameSync(temp, file);
  return true;
}

export function loadQuota(client, now = Date.now(), freshMs = FRESH_MS) {
  if (!CLIENTS.includes(client)) return undefined;
  let quota;
  try { quota = JSON.parse(readFileSync(join(quotaHome(), client + ".json"), "utf8")); } catch { return undefined; }
  if (!quota || typeof quota !== "object") return undefined;
  const fresh = Object.fromEntries(Object.entries(quota).filter(([, entry]) =>
    percent(entry?.usedPercent) !== undefined && Number.isFinite(entry.observedAt) &&
    now - entry.observedAt * 1000 <= freshMs &&
    // A window that already reset says nothing about the new one.
    !(Number.isFinite(entry.resetsAt) && entry.resetsAt * 1000 <= now)));
  return Object.keys(fresh).length ? fresh : undefined;
}

// Short labels shared by the status line, the per-response line and the dashboard.
export function windowLabel(entry, name = "") {
  if (entry?.windowMinutes === 300) return "5h";
  if (entry?.windowMinutes === 10080) return name.endsWith("_opus") ? "sem·opus" : name.endsWith("_sonnet") ? "sem·sonnet" : "sem";
  if (Number.isFinite(entry?.windowMinutes)) return entry.windowMinutes >= 1440
    ? Math.round(entry.windowMinutes / 1440) + "d" : Math.round(entry.windowMinutes / 60) + "h";
  return name || "cota";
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
  const quota = quotaEntries(metric.quota);
  if (quota.length) {
    parts.push("cota " + quota.map(([name, entry]) => {
      const reset = resetLabel(entry.resetsAt, now);
      return windowLabel(entry, name) + " " + Math.round(entry.usedPercent) + "%" + (reset ? " até " + reset : "");
    }).join(" · "));
  } else {
    parts.push("cota indisponível");
  }
  return "PATHOS · " + parts.join(" · ");
}
