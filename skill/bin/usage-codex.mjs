import { loadRatesCatalog, normalizeTierName, priceUsageEvent } from "./usage-prices.mjs";

const COUNTS = {
  input_tokens: "inputTokens",
  cached_input_tokens: "cacheReadTokens",
  cache_write_input_tokens: "cacheCreationTokens",
  output_tokens: "outputTokens",
  reasoning_output_tokens: "reasoningOutputTokens",
  total_tokens: "totalTokens",
};

function normalize(usage) {
  const counts = Object.fromEntries(Object.entries(COUNTS).map(([raw, key]) => [key, usage[raw] ?? 0]));
  counts.inputTokens -= counts.cacheReadTokens;
  return counts;
}

function difference(total, previous) {
  return Object.fromEntries(Object.keys(COUNTS).map((field) => [field, (total[field] ?? 0) - (previous[field] ?? 0)]));
}

function matches(left, right) {
  return Object.keys(COUNTS).every((field) => (left[field] ?? 0) === (right[field] ?? 0));
}

export function codexUsage(entries, options = {}) {
  const catalog = options.catalog ?? loadRatesCatalog();
  const events = options.collectEvents ? [] : null;
  const models = Object.create(null);
  const unpricedModels = new Set();
  const responses = new Map(), pendingCompactions = new Map(), seenCompactions = new Set();
  let total = {}, ownTotal = {}, hasSeenTokenCount = false, forked = false;
  let context, currentModel, activeModel, selectedModel, selectedTier, activeTier, quota = {};
  let pricedTokens = 0, estimatedUsd = 0, compactionTokens = 0, assumedStandardTokens = 0;
  let incompleteEvents = 0;

  function add(usage, model, tier, compaction = false, priceable = true, timestamp = undefined) {
    const counts = normalize(usage);
    const displayModel = model ?? "indisponível";
    const resolvedTier = normalizeTierName(tier);
    const row = models[displayModel] ??= { ...normalize({}), compactionTokens: 0, tiers: Object.create(null) };
    const tierBreakdown = row.tiers[resolvedTier] ??= normalize({});
    for (const [key, value] of Object.entries(counts)) {
      row[key] += value;
      tierBreakdown[key] += value;
    }
    if (compaction) {
      row.compactionTokens += counts.totalTokens;
      compactionTokens += counts.totalTokens;
    }
    const priced = priceable
      ? priceUsageEvent("codex", { model, tier: resolvedTier, rawInputTokens: usage.input_tokens ?? 0, ...counts }, catalog)
      : { costUsd: undefined, unpriced: true };
    const amount = priced.unpriced ? undefined : priced.costUsd;
    if (amount === undefined) {
      if (priceable && model) unpricedModels.add(displayModel);
      else if (priceable && !model) unpricedModels.add(displayModel);
      if (events && counts.totalTokens > 0) {
        events.push({
          timestamp,
          model: displayModel,
          tier: resolvedTier,
          ...counts,
          inputTokens: Math.max(0, counts.inputTokens - counts.cacheCreationTokens),
          costUsd: undefined,
          unpriced: true,
          compaction,
        });
      }
      return;
    }
    if (tier == null) assumedStandardTokens += counts.totalTokens;
    row.estimatedUsd = (row.estimatedUsd ?? 0) + amount;
    estimatedUsd += amount;
    pricedTokens += counts.totalTokens;
    if (events && counts.totalTokens > 0) {
      events.push({
        timestamp,
        model: displayModel,
        tier: resolvedTier,
        ...counts,
        inputTokens: Math.max(0, counts.inputTokens - counts.cacheCreationTokens),
        costUsd: amount,
        unpriced: false,
        compaction,
      });
    }
  }

  for (const event of entries) {
    const data = event.payload ?? {};
    const timestamp = event.timestamp;
    if (event.type === "session_meta") {
      if (data.forked_from_id) forked = true;
    } else if (event.type === "turn_context") {
      currentModel = activeModel = data.model ?? activeModel;
      activeTier = data.service_tier ?? activeTier;
    } else if (event.type === "token_usage_record" && data.response_id && data.usage) {
      // The next distinct response closes the preceding compaction's accounting interval.
      for (const [id, record] of pendingCompactions) {
        if (id === data.response_id) continue;
        add(record.usage, record.model, record.tier, true, true, record.timestamp ?? timestamp);
        pendingCompactions.delete(id);
      }
      responses.set(data.response_id, {
        usage: data.usage,
        model: data.model ?? data.model_slug ?? activeModel,
        tier: data.service_tier ?? activeTier,
        timestamp,
      });
    } else if (event.type === "compacted" && !seenCompactions.has(data.compaction_response_id)) {
      const id = data.compaction_response_id;
      const embedded = data.latest_token_usage_record;
      const record = responses.get(id) ?? (id && embedded?.response_id === id && embedded?.usage ? {
        usage: embedded.usage,
        model: embedded.model ?? embedded.model_slug ?? activeModel,
        tier: embedded.service_tier ?? activeTier,
        timestamp,
      } : undefined);
      if (!id || !record) {
        incompleteEvents++;
        continue;
      }
      seenCompactions.add(id);
      pendingCompactions.set(id, record);
    } else if (event.type === "event_msg" && data.type === "task_started") {
      activeModel = selectedModel ?? activeModel;
      activeTier = selectedTier;
    } else if (event.type === "event_msg" && data.type === "thread_settings_applied") {
      selectedModel = data.thread_settings?.model ?? selectedModel;
      selectedTier = data.thread_settings?.service_tier ?? selectedTier;
    } else if (event.type === "event_msg" && data.type === "token_count") {
      const rates = data.rate_limits;
      if (rates) quota = Object.fromEntries(["primary", "secondary"].flatMap((name) => {
        const entry = rates[name];
        return typeof entry?.used_percent === "number" ?
          [[name, { usedPercent: entry.used_percent, windowMinutes: entry.window_minutes, resetsAt: entry.resets_at }]] : [];
      }));
      const info = data.info;
      if (typeof info?.total_token_usage?.total_tokens !== "number") continue;
      let delta = difference(info.total_token_usage, total);
      total = info.total_token_usage;
      const isInitialForkJump = !hasSeenTokenCount &&
        typeof info.last_token_usage?.total_tokens === "number" &&
        !matches(delta, info.last_token_usage) &&
        (forked || delta.total_tokens > info.last_token_usage.total_tokens * 2);
      hasSeenTokenCount = true;
      if (isInitialForkJump) {
        delta = difference(info.last_token_usage, {});
      }
      context = { inputTokens: info.last_token_usage?.input_tokens, windowTokens: info.model_context_window };
      if (Object.values(delta).some((count) => count < 0)) {
        incompleteEvents++;
        pendingCompactions.clear();
        continue;
      }
      for (const field of Object.keys(COUNTS)) {
        ownTotal[field] = (ownTotal[field] ?? 0) + (delta[field] ?? 0);
      }
      if (delta.total_tokens > 0) {
        const included = [...pendingCompactions].find(([, record]) => matches(delta, record.usage));
        if (included) pendingCompactions.delete(included[0]);
        add(
          delta,
          included?.[1].model ?? activeModel,
          included?.[1].tier ?? activeTier,
          false,
          !info.last_token_usage || matches(delta, info.last_token_usage),
          timestamp,
        );
      }
      if (delta.total_tokens === 0) {
        for (const record of pendingCompactions.values()) record.unchanged = true;
      }
    }
  }
  for (const record of pendingCompactions.values()) {
    if (record.unchanged) add(record.usage, record.model, record.tier, true, true, record.timestamp);
    else incompleteEvents++;
  }
  if (typeof total.total_tokens !== "number") return undefined;
  const sessionTotals = typeof ownTotal.total_tokens === "number" ? ownTotal : total;
  const coveredTokens = sessionTotals.total_tokens + compactionTokens;
  const attributedTokens = Object.values(models).reduce((sum, row) => sum + row.totalTokens, 0);
  const complete = !incompleteEvents && attributedTokens === coveredTokens && pricedTokens === coveredTokens;
  const unpricedList = [...unpricedModels];
  return {
    ...normalize(sessionTotals),
    currentModel,
    context,
    quota,
    models,
    ...(complete ? { totalCost: estimatedUsd } : {}),
    pricing: {
      basis: "openai-api-estimate",
      method: "codex-response-v1",
      catalog: catalog.openaiCatalogId ?? catalog.id,
      status: complete ? "complete" : "partial",
      ...(pricedTokens ? { coveredUsd: estimatedUsd } : {}),
      ...(unpricedList.length ? { unpricedModels: unpricedList } : {}),
      pricedTokens,
      coveredTokens,
      compactionTokens,
      assumedStandardTokens,
      incompleteEvents,
    },
    ...(events ? { events } : {}),
  };
}
