// Convert trusted call receipts into paired inputs for expansionEconomics.
// No prompt bodies, API credentials or filesystem access are required.
const tokenKinds = ["fresh", "cached", "write", "output"];
const amount = n => Number.isFinite(n) && n >= 0;
const count = n => Number.isSafeInteger(n) && n >= 0;
const label = s => typeof s === "string" && s.length > 0 && s.trim() === s;

function identifiers(ids) {
  if (!Array.isArray(ids) || !ids.length) return null;
  const unique = new Set(ids);
  if (unique.size !== ids.length || !Array.from(unique).every(label)) return null;
  return [...unique].sort();
}

function measure(arm, paid, model, rates, sessions) {
  const { calls, verified, seconds, decisions } = arm ?? {};
  const accepted = identifiers(verified);
  if (!accepted || !Array.isArray(calls) || !Array.isArray(decisions) ||
      decisions.length !== (paid ? accepted.length : 0)) return null;
  const times = ["rank", "jev", "build", "validation"].map(k => seconds?.[k]);
  if (!times.every(amount)) return null;
  let elapsed = times.reduce((a, b) => a + b, 0);
  let usd = 0;
  const initial = new Set(), batches = new Set(), prompts = new Map();
  const tasks = new Set(accepted);
  for (const call of calls) {
    const { session, ids, promptSha, phase, prep, delivery } = call ?? {};
    const batch = identifiers(ids);
    if (!batch || !batch.every(id => tasks.has(id)) ||
        !label(session) || sessions.has(session) || call.model !== model ||
        typeof promptSha !== "string" || !/^[0-9a-f]{64}$/i.test(promptSha) ||
        !["first", "repair"].includes(phase) || !amount(prep) ||
        delivery?.calls !== 1 || !count(delivery.total) ||
        !tokenKinds.every(k => count(delivery[k])) ||
        tokenKinds.reduce((sum, k) => sum + delivery[k], 0) !== delivery.total) return null;
    sessions.add(session);
    if (phase === "first") {
      for (const id of batch) {
        if (initial.has(id)) return null;
        initial.add(id);
      }
      batches.add(JSON.stringify(batch));
    }
    const cost = tokenKinds.reduce((sum, k) => sum + delivery[k] * rates[k], 0) / 1e6;
    elapsed += prep;
    usd += cost;
    const key = JSON.stringify([phase, promptSha.toLowerCase(), batch]);
    if (!prompts.has(key)) prompts.set(key, []);
    prompts.get(key).push(cost);
  }
  if (initial.size !== tasks.size) return null;
  const seen = new Set();
  for (const decision of decisions) {
    if (!tasks.has(decision?.id) || seen.has(decision.id)) return null;
    seen.add(decision.id);
    if (decision.skipped === true) {
      if ("inputTokens" in decision) return null;
    } else {
      if ("skipped" in decision || !count(decision.inputTokens) || !decision.inputTokens) return null;
      usd += decision.inputTokens * rates.jev / 1e6;
    }
  }
  if (!amount(usd) || !amount(elapsed)) return null;
  return { accepted, batches, elapsed, usd, prompts };
}

export function meterExpansion(cohorts) {
  if (!Array.isArray(cohorts) || !cohorts.length) return null;
  const sessions = new Set(), tasks = new Set(), ids = new Set();
  const rows = [];
  for (const cohort of cohorts) {
    const { id, model, rates } = cohort ?? {};
    if (!label(id) || ids.has(id) || !label(model) || model !== cohorts[0].model ||
        ![...tokenKinds, "jev"].every(k => amount(rates?.[k]) && rates[k] === cohorts[0].rates[k]) ||
        !rates.jev || !rates.fresh || !rates.output) return null;
    ids.add(id);
    const local = measure(cohort.local, false, model, rates, sessions);
    const jev = measure(cohort.jev, true, model, rates, sessions);
    if (!local || !jev || local.batches.size !== jev.batches.size ||
        ![...local.batches].every(key => jev.batches.has(key))) return null;
    for (const task of local.accepted) {
      if (tasks.has(task)) return null;
      tasks.add(task);
    }
    let identicalDeltaUsd = 0;
    for (const [key, costs] of local.prompts) {
      const other = jev.prompts.get(key);
      if (!other) continue;
      // Repeated retries can have identical prompts. Pair only the common
      // multiplicity and use mean cost to avoid dependence on arrival order.
      const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
      identicalDeltaUsd += Math.min(costs.length, other.length) * (mean(costs) - mean(other));
    }
    if (!Number.isFinite(identicalDeltaUsd)) return null;
    rows.push({ id, tasks: local.accepted.length, localVerified: local.accepted.length,
      jevVerified: jev.accepted.length, localUsd: local.usd, jevUsd: jev.usd,
      localSeconds: local.elapsed, jevSeconds: jev.elapsed, identicalDeltaUsd });
  }
  return rows;
}
