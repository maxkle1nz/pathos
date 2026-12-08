const VALID_PERCENT = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

const EARLY_PERCENT = 10;
const EARLY_USED_PERCENT = 50;

export function computePace({ usedPercent, windowStart, resetsAt, windowMs, now = Date.now() } = {}) {
  const start = Number.isFinite(windowStart) ? windowStart : Number.isFinite(resetsAt) ? resetsAt - windowMs : undefined;
  if (!VALID_PERCENT(usedPercent) || !Number.isFinite(start) || !Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(now)) {
    return { state: "sem leitura" };
  }

  const end = start + windowMs;
  if (now < start || now >= end) return { state: "sem leitura" };

  const elapsedMs = now - start;
  const elapsedPercent = elapsedMs / windowMs * 100;
  const pace = usedPercent - elapsedPercent;
  // At the instant a window starts, a linear projection is undefined. Keep the observed pace, but do not divide by zero.
  // Early in a window a linear projection is noise: only project once 10% has elapsed, or use is already heavy.
  const early = elapsedPercent < EARLY_PERCENT && usedPercent < EARLY_USED_PERCENT;
  const projectionPercent = elapsedMs > 0 && !early ? usedPercent / elapsedPercent * 100 : undefined;
  // Three states by pace; a projection slightly past 100% while within +-10 points is still "no ritmo".
  const state = early ? "cedo para projetar"
    : pace >= 10 ? "vai estourar antes de renovar"
    : pace <= -10 ? "folga"
      : "no ritmo";
  const estimatedAt = state === "vai estourar antes de renovar" && usedPercent > 0 ? start + elapsedMs * 100 / usedPercent : undefined;

  return {
    state,
    usedPercent,
    elapsedPercent,
    pace,
    ...(projectionPercent !== undefined ? { projectionPercent } : {}),
    ...(estimatedAt !== undefined ? { estimatedAt } : {}),
  };
}

export function paceLabel(result, now = Date.now(), timeZone) {
  if (result?.state === "vai estourar antes de renovar" && Number.isFinite(result.estimatedAt)) {
    const zone = timeZone ? { timeZone } : {};
    const at = new Date(result.estimatedAt);
    const time = at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false, ...zone });
    const day = (date) => date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", ...zone });
    // Without a date a time on another day reads as already past.
    return "estoura ~" + (day(at) === day(new Date(now)) ? "" : day(at) + " ") + time;
  }
  return "";
}

export const LOW_QUOTA_PERCENT = 15;

// quotas: { claude: quota, codex: quota, antigravity: quota }. One alert per engine, from its tightest window.
export function lowQuotaAlerts(quotas = {}, threshold = LOW_QUOTA_PERCENT) {
  const alerts = [];
  for (const [engine, quota] of Object.entries(quotas)) {
    const remaining = Object.values(quota ?? {})
      .filter((entry) => VALID_PERCENT(entry?.usedPercent)).map((entry) => 100 - entry.usedPercent);
    if (!remaining.length) continue;
    const min = Math.min(...remaining);
    if (min < threshold) alerts.push({ engine, remainingPercent: min, line: "cota baixa: " + engine + " " + Math.round(min) + "%" });
  }
  return alerts;
}
