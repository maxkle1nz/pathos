// Preview only. The coordinator must derive these signals from current authorities,
// never from a brief or peer message. Recheck them before reserving or dispatching.
// budgetOk covers tokens and calls for all candidates. Costs are comparable
// estimates through acceptance, including retries, cache and summary generation.
const priced = n => Number.isFinite(n) && n >= 0;
const count = n => Number.isSafeInteger(n) && n >= 0;

export function planRoute(input) {
  const preview = (route, estimatedCost, ...reasons) => ({
    route, reasons, preview: true, estimatedCost: priced(estimatedCost) ? estimatedCost : null,
  });
  if (input?.ready !== true) return preview("blocked", null, "not-ready");
  if (input.localVerified === true) return preview("local", 0, "verified-complete");

  const blockers = [];
  if (input.targetAllowed !== true) blockers.push("target-unconfirmed");
  if (input.budgetOk !== true) blockers.push("budget-unconfirmed");
  if (input.checkpointValid !== true) blockers.push("checkpoint-required");
  if (blockers.length) return preview("blocked", null, ...blockers);

  const { sessionVerified, contextUsed, contextLimit, preparePct = 60, stopPct = 85,
    changed = false, compactAllowed, costs } = input;
  const { fresh, resume, compact } = costs ?? {};
  const start = (...why) => preview("fresh", fresh, ...why, ...(priced(fresh) ? [] : ["price-unknown"]));
  if (sessionVerified !== true) return start("session-unverified");
  if (typeof changed !== "boolean") return start("change-unverified");
  if (!count(contextUsed) || !count(contextLimit) || !contextLimit) return start("context-unknown");
  if (![preparePct, stopPct].every(Number.isFinite) || preparePct <= 0 || preparePct >= stopPct || stopPct > 100)
    return start("invalid-thresholds");
  const pct = contextUsed * 100 / contextLimit;
  if (pct >= stopPct) return start("context-limit", "rehydrate");
  if (!priced(fresh) || !priced(resume)) return start("comparison-incomplete");
  if (pct >= preparePct) {
    // The stress trial did not justify automatic early compaction.
    if (compactAllowed === true && priced(compact) && compact < Math.min(fresh, resume))
      return preview("compact", compact, "prepare-checkpoint", "compact-cheaper", "revalidate-after");
    return start("prepare-checkpoint", "context-pressure");
  }
  if (resume >= fresh) return start("fresh-no-dearer");
  return preview("resume", resume, changed ? "refresh-references" : "continue", "resume-cheaper");
}
