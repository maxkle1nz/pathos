import { readFileSync } from "node:fs";
import { claudeQuota, loadQuota, quotaEntries, resetLabel, saveQuota, windowLabel } from "./usage-quota.mjs";
import { computePace, paceLabel } from "./usage-pace.mjs";

// Claude Code status line: reads the session JSON on stdin and prints one line.
// Plan quota (OAuth) is the main metric; it is also cached so `usage sample` and the dashboard can show it.

const SHORT = (value) => !Number.isFinite(value) ? "—" : value >= 1e6
  ? (value / 1e6).toFixed(value >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M"
  : value >= 1e3 ? Math.round(value / 1e3) + "k" : String(value);

function paint(text, level, color) {
  if (!color) return text;
  const code = level >= 90 ? "31" : level >= 70 ? "33" : level === undefined ? "2" : "32";
  return "\x1b[" + code + "m" + text + "\x1b[0m";
}

export function claudeContext(payload) {
  const window = payload?.context_window;
  if (!window || typeof window !== "object") return undefined;
  const usage = window.current_usage;
  const used = usage && typeof usage === "object"
    ? ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]
      .reduce((sum, field) => sum + (Number.isFinite(usage[field]) ? usage[field] : 0), 0)
    : undefined;
  const size = Number.isFinite(window.context_window_size) ? window.context_window_size : undefined;
  const percent = Number.isFinite(window.used_percentage) ? window.used_percentage
    : used !== undefined && size ? used / size * 100 : undefined;
  return { inputTokens: used, windowTokens: size, percent };
}

export function renderStatusline(payload, { quota, now = Date.now(), color = false, timeZone } = {}) {
  const parts = [paint("PATHOS", undefined, color)];
  const model = payload?.model?.display_name ?? payload?.model?.id;
  if (typeof model === "string" && model) parts.push(model);
  const context = claudeContext(payload);
  if (context && (context.inputTokens !== undefined || context.percent !== undefined)) {
    const amount = context.inputTokens !== undefined ? SHORT(context.inputTokens) + (context.windowTokens ? "/" + SHORT(context.windowTokens) : "") : "";
    const share = context.percent !== undefined ? Math.round(context.percent) + "%" : "";
    parts.push(paint(("ctx " + [amount, share].filter(Boolean).join(" ")).trim(), context.percent, color));
  }
  const entries = quotaEntries(quota);
  if (entries.length) {
    for (const [name, entry] of entries) {
      const reset = resetLabel(entry.resetsAt, now, timeZone);
      const pace = computePace({ usedPercent: entry.usedPercent,
        resetsAt: Number.isFinite(entry.resetsAt) ? entry.resetsAt * 1000 : undefined,
        windowMs: Number.isFinite(entry.windowMinutes) ? entry.windowMinutes * 60_000 : undefined, now });
      const marker = paceLabel(pace, now, timeZone);
      if (marker) parts.push(marker);
      parts.push(paint(windowLabel(entry, name) + " " + Math.round(entry.usedPercent) + "%", entry.usedPercent, color) +
        (reset ? " até " + reset : ""));
    }
  } else if (payload?.rate_limits_available === false) {
    parts.push(paint("cota: não se aplica (API)", undefined, color));
  } else {
    parts.push(paint("cota: aguardando leitura", undefined, color));
  }
  return parts.join(" · ");
}

export function statusline(input, options = {}) {
  let payload = {};
  try { payload = JSON.parse(input || "{}"); } catch { payload = {}; }
  const now = options.now ?? Date.now();
  const live = claudeQuota(payload, now);
  if (live) {
    try { saveQuota("claude", live); } catch { /* the line still renders without the cache */ }
  }
  const quota = live ?? loadQuota("claude", now, undefined, { account: true });
  return renderStatusline(payload, { ...options, now, quota });
}

export function runStatusline() {
  let input = "";
  try { input = readFileSync(0, "utf8"); } catch { input = ""; }
  try {
    process.stdout.write(statusline(input, { color: !process.env.NO_COLOR }) + "\n");
  } catch {
    process.stdout.write("PATHOS\n");
  }
}

if (/statusline\.mjs$/.test(process.argv[1] ?? "")) runStatusline();
