const counters = ["inputTokens", "outputTokens", "cacheReadInputTokens", "cacheCreationInputTokens"];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const amount = value => Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 1e6));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function valid(point) {
  return object(point) && typeof point.sessionId === "string" && uuid.test(point.sessionId)
    && typeof point.model === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(point.model)
    && amount(point.costUsd)
    && counters.every(k => Number.isSafeInteger(point[k]) && point[k] >= 0)
    && Number.isSafeInteger(counters.reduce((n,k) => n + point[k], 0));
}

// modelUsage includes compaction overhead that can be absent from per-call usage.
export function claudePoint(result, model) {
  const models = result?.modelUsage;
  if (result?.type !== "result" || typeof model !== "string" || !object(models)
      || Object.keys(models).length !== 1 || !Object.hasOwn(models, model) || !object(models[model]))
    throw new Error("Expected a single Claude result for the reserved model.");
  const row = models[model];
  const point = {sessionId: result.session_id, model, costUsd: result.total_cost_usd};
  for (const k of counters) point[k] = row[k];
  if (!valid(point) || !amount(row.costUSD) || Math.abs(row.costUSD - point.costUsd) >= 1e-7)
    throw new Error("Inconsistent Claude usage or session.");
  return point;
}

// Only null means a confirmed fresh session. Unknown price is never zero.
export function verifyInterval(previous, point, receipt) {
  if (!valid(point) || !object(receipt) || receipt.sessionId !== point.sessionId
      || !Number.isSafeInteger(receipt.tokens) || receipt.tokens <= 0 || !amount(receipt.costUsd)) return false;
  if (previous !== null && (!valid(previous) || previous.sessionId !== point.sessionId
      || previous.model !== point.model || previous.costUsd > point.costUsd)) return false;
  let tokens = 0;
  for (const k of counters) {
    const delta = point[k] - (previous?.[k] ?? 0);
    if (delta < 0) return false;
    tokens += delta;
  }
  const cost = point.costUsd - (previous?.costUsd ?? 0);
  // Allow one microdollar on the archived interval, plus floating-point subtraction noise.
  return tokens === receipt.tokens &&
    Math.abs(cost - receipt.costUsd) <= 1e-6 + Number.EPSILON * Math.max(1, point.costUsd);
}
