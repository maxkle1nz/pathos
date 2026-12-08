import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const BUNDLED_USAGE_RATES = JSON.parse(
  readFileSync(new URL("../references/usage-rates.json", import.meta.url), "utf8"),
);
const BUNDLED_OPENAI_RATES = JSON.parse(
  readFileSync(new URL("../references/openai-rates.json", import.meta.url), "utf8"),
);

export const UNPRICED_LABEL = "sem tarifa";

export function ratesOverridePath() {
  const home = resolve(process.env.PATHOS_MEMORY_HOME || join(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
  return join(home, "usage-rates.override.json");
}

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh)$/i;
const DATE_SUFFIX_RE = /-\d{8}(?:[-@]v?\d+)?$/i;
const PROVIDER_PREFIX_RE = /^(?:anthropic|openai|google|vertex_ai|bedrock|us\.anthropic|eu\.anthropic)\./i;

export function normalizeTierName(tier) {
  return ({ default: "standard", standard: "standard", priority: "fast", fast: "fast" })[tier] ?? (tier ?? "standard");
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function normalizeModelName(client, model) {
  if (typeof model !== "string") return "";
  let name = model.trim();
  if (!name) return "";
  name = name.replace(PROVIDER_PREFIX_RE, "");
  if (client === "antigravity") {
    name = name.replace(EFFORT_SUFFIX_RE, "");
  }
  return name;
}

function candidateKeys(client, model) {
  const raw = typeof model === "string" ? model.trim() : "";
  if (!raw) return [];
  const noPrefix = raw.replace(PROVIDER_PREFIX_RE, "");
  const out = [raw, noPrefix];
  if (client === "antigravity") {
    out.push(noPrefix.replace(EFFORT_SUFFIX_RE, ""));
  }
  if (client === "claude") {
    out.push(noPrefix.replace(DATE_SUFFIX_RE, ""));
  }
  if (client === "codex") {
    out.push(noPrefix.replace(/-\d{4}-\d{2}-\d{2}$/, ""));
  }
  return [...new Set(out.filter(Boolean))];
}

const NESTED_RATE_KEYS = new Set(["standard", "fast", "aboveRates"]);
const PROTECTED_META_KEYS = new Set(["line", "bestFor"]);

function mergeModelEntry(baseEntry, overrideEntry) {
  if (!overrideEntry || typeof overrideEntry !== "object") return baseEntry;
  if (!baseEntry || typeof baseEntry !== "object") return { ...overrideEntry };
  const merged = { ...baseEntry };
  for (const [k, v] of Object.entries(overrideEntry)) {
    if (PROTECTED_META_KEYS.has(k) || v === undefined) continue;
    if (NESTED_RATE_KEYS.has(k) && v && typeof v === "object" && !Array.isArray(v)) {
      merged[k] = baseEntry[k] && typeof baseEntry[k] === "object" ? { ...baseEntry[k], ...v } : { ...v };
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

function mergeModels(base, extra) {
  if (!extra || typeof extra !== "object") return base;
  const out = { ...base };
  for (const [model, entry] of Object.entries(extra)) {
    out[model] = mergeModelEntry(out[model], entry);
  }
  return out;
}

export function loadBundledCatalog() {
  return {
    id: BUNDLED_USAGE_RATES.id,
    openaiCatalogId: BUNDLED_OPENAI_RATES.id,
    source: BUNDLED_USAGE_RATES.source,
    verifiedOn: BUNDLED_USAGE_RATES.verifiedOn,
    pricingSource: BUNDLED_USAGE_RATES.source,
    pricingDate: BUNDLED_USAGE_RATES.verifiedOn,
    hasOverride: false,
    longContext: { ...(BUNDLED_OPENAI_RATES.longContext ?? { aboveInputTokens: 272000, inputMultiplier: 2, outputMultiplier: 1.5 }) },
    clients: {
      claude: structuredClone(BUNDLED_USAGE_RATES.clients?.claude?.models ?? {}),
      antigravity: structuredClone(BUNDLED_USAGE_RATES.clients?.antigravity?.models ?? {}),
      codex: structuredClone(BUNDLED_OPENAI_RATES.models ?? {}),
    },
  };
}

export function loadRatesCatalog(overridePath = process.env.PATHOS_USAGE_RATES) {
  const bundled = loadBundledCatalog();
  let claudeModels = bundled.clients.claude;
  let antigravityModels = bundled.clients.antigravity;
  let codexModels = bundled.clients.codex;
  let longContext = bundled.longContext;
  let source = bundled.id;
  const openaiCatalogId = bundled.openaiCatalogId;
  let pricingSource = bundled.pricingSource;
  let pricingDate = bundled.pricingDate;
  let verifiedOn = bundled.verifiedOn;
  let hasOverride = false;

  const effectivePath = typeof overridePath === "string" && overridePath.trim()
    ? overridePath.trim()
    : ratesOverridePath();

  if (effectivePath && existsSync(effectivePath)) {
    try {
      const custom = JSON.parse(readFileSync(effectivePath, "utf8"));
      if (custom && typeof custom === "object") {
        hasOverride = true;
        // Supports both simplified { claude: {...}, antigravity: {...}, codex: {...} }
        // and full { clients: { claude: { models: ... } } } overrides.
        const customClaude = custom.clients?.claude?.models ?? custom.claude;
        const customAnti = custom.clients?.antigravity?.models ?? custom.antigravity;
        const customCodex = custom.clients?.codex?.models ?? custom.codex ?? custom.models;
        if (customClaude) claudeModels = mergeModels(claudeModels, customClaude);
        if (customAnti) antigravityModels = mergeModels(antigravityModels, customAnti);
        if (customCodex) codexModels = mergeModels(codexModels, customCodex);
        if (custom.longContext) longContext = { ...longContext, ...custom.longContext };
        if (typeof custom.id === "string" && custom.id.trim()) source = `${source}+${custom.id.trim()}`;
        else source = `${source}+override`;
        if (typeof custom.source === "string" && custom.source.trim()) {
          pricingSource = `${custom.source.trim()} + bundled fallback`;
        } else {
          pricingSource = `${bundled.pricingSource} + override`;
        }
        if (typeof custom.fetchedAt === "string" && custom.fetchedAt.trim()) {
          pricingDate = custom.fetchedAt.trim();
          const datePrefix = pricingDate.slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(datePrefix)) verifiedOn = datePrefix;
        } else if (typeof custom.verifiedOn === "string" && custom.verifiedOn.trim()) {
          pricingDate = custom.verifiedOn.trim();
          verifiedOn = pricingDate.slice(0, 10);
        }
      }
    } catch {
      // Ignore malformed override files so deterministic bundled fallback remains intact.
    }
  }

  return {
    id: source,
    openaiCatalogId,
    verifiedOn,
    pricingSource,
    pricingDate,
    hasOverride,
    longContext,
    clients: {
      claude: claudeModels,
      antigravity: antigravityModels,
      codex: codexModels,
    },
  };
}

export function lookupRate(client, model, opts = {}, catalog = loadRatesCatalog()) {
  const table = catalog.clients?.[client];
  if (!table) return undefined;
  const keys = candidateKeys(client, model);
  let entry;
  let matchedModel;
  for (const key of keys) {
    if (Object.hasOwn(table, key)) {
      entry = table[key];
      matchedModel = key;
      break;
    }
  }
  if (!entry || typeof entry !== "object") return undefined;

  if (client === "codex") {
    const tier = normalizeTierName(opts.tier);
    const tierRates = Object.hasOwn(entry, "standard") || Object.hasOwn(entry, "fast")
      ? (Object.hasOwn(entry, tier) ? entry[tier] : undefined)
      : (tier === "standard" ? entry : undefined);
    if (!tierRates || typeof tierRates !== "object") return undefined;
    return { model: matchedModel, tier, rates: tierRates, entry, longContext: catalog.longContext };
  }

  return { model: matchedModel, tier: "standard", rates: entry, entry };
}

/**
 * Computes USD cost for a single usage event / turn.
 * Returns { costUsd, unpriced, tier, longContextApplied, matchedModel }.
 * - Never returns silent 0 for an unpriced model: costUsd is undefined and unpriced is true.
 * - For Claude: distinguishes 5m vs 1h cache writes when cacheCreation1hTokens / cacheCreation5mTokens are supplied,
 *   and applies >100k context threshold when entry.aboveContextTokens is defined (e.g., claude-haiku-5-5).
 * - For Codex: bills non-cached inputTokens = input_tokens - cacheReadTokens - cacheCreationTokens,
 *   respects service_tier (standard/fast), and applies >272k long-context multipliers when entry.longContext !== false.
 * - For Antigravity: normalizes effort suffix (-low/-medium/-high/-xhigh), bills visible output + thinking output
 *   at outputTokens rate, and applies >200k tiered rates when entry.aboveInputTokens is defined.
 */
export function priceUsageEvent(client, event, catalog = loadRatesCatalog()) {
  const model = event.model ?? event.currentModel;
  const lookup = lookupRate(client, model, { tier: event.tier }, catalog);
  if (!lookup) {
    return { costUsd: undefined, unpriced: true, tier: normalizeTierName(event.tier), longContextApplied: false, matchedModel: undefined };
  }

  const input = num(event.inputTokens) ?? 0;
  const cacheRead = num(event.cacheReadTokens) ?? 0;
  const cacheCreation = num(event.cacheCreationTokens) ?? 0;
  const cacheCreation5m = num(event.cacheCreation5mTokens);
  const cacheCreation1h = num(event.cacheCreation1hTokens);
  const output = num(event.outputTokens) ?? 0;
  const reasoning = num(event.reasoningOutputTokens) ?? 0;

  let activeRates = lookup.rates;
  let longContextApplied = false;

  if (client === "claude") {
    const contextSize = input + cacheRead + cacheCreation;
    if (lookup.entry.aboveContextTokens && contextSize > lookup.entry.aboveContextTokens && lookup.entry.aboveRates) {
      activeRates = lookup.entry.aboveRates;
      longContextApplied = true;
    }
    const cw5m = cacheCreation5m !== undefined || cacheCreation1h !== undefined
      ? (cacheCreation5m ?? Math.max(0, cacheCreation - (cacheCreation1h ?? 0)))
      : cacheCreation;
    const cw1h = cacheCreation1h ?? 0;

    if (input > 0 && num(activeRates.inputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    if (cacheRead > 0 && num(activeRates.cacheReadTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    if (cw5m > 0 && num(activeRates.cacheCreationTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    if (cw1h > 0 && num(activeRates.cacheCreation1hTokens ?? activeRates.cacheCreationTokens) === undefined) {
      return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    }
    if (output > 0 && num(activeRates.outputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };

    const cost =
      (input * (activeRates.inputTokens ?? 0) +
        cacheRead * (activeRates.cacheReadTokens ?? 0) +
        cw5m * (activeRates.cacheCreationTokens ?? 0) +
        cw1h * (activeRates.cacheCreation1hTokens ?? activeRates.cacheCreationTokens ?? 0) +
        output * (activeRates.outputTokens ?? 0)) / 1e6;

    return { costUsd: cost, unpriced: false, tier: "standard", longContextApplied, matchedModel: lookup.model };
  }

  if (client === "codex") {
    // Event may pass raw OpenAI counters (rawInputTokens) or already-split non-cached inputTokens.
    const rawInput = event.rawInputTokens !== undefined ? num(event.rawInputTokens) ?? 0 : input + cacheRead + cacheCreation;
    const nonCachedInput = event.rawInputTokens !== undefined ? rawInput - cacheRead - cacheCreation : input;
    if (nonCachedInput < 0) {
      return { costUsd: undefined, unpriced: true, tier: lookup.tier, longContextApplied: false, matchedModel: lookup.model };
    }
    const supportsLong = lookup.entry.longContext === true;
    const above = lookup.longContext?.aboveInputTokens ?? 272000;
    const long = supportsLong && rawInput > above;
    longContextApplied = long;
    const inMult = long ? (lookup.longContext?.inputMultiplier ?? 2) : 1;
    const outMult = long ? (lookup.longContext?.outputMultiplier ?? 1.5) : 1;

    if (nonCachedInput > 0 && num(activeRates.inputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: lookup.tier, longContextApplied, matchedModel: lookup.model };
    if (cacheRead > 0 && num(activeRates.cacheReadTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: lookup.tier, longContextApplied, matchedModel: lookup.model };
    if (cacheCreation > 0 && num(activeRates.cacheCreationTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: lookup.tier, longContextApplied, matchedModel: lookup.model };
    if (output > 0 && num(activeRates.outputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: lookup.tier, longContextApplied, matchedModel: lookup.model };

    const cost =
      (nonCachedInput * (activeRates.inputTokens ?? 0) * inMult +
        cacheRead * (activeRates.cacheReadTokens ?? 0) * inMult +
        cacheCreation * (activeRates.cacheCreationTokens ?? 0) * inMult +
        output * (activeRates.outputTokens ?? 0) * outMult) / 1e6;

    return { costUsd: cost, unpriced: false, tier: lookup.tier, longContextApplied, matchedModel: lookup.model };
  }

  if (client === "antigravity") {
    if (lookup.entry.aboveInputTokens && input > lookup.entry.aboveInputTokens && lookup.entry.aboveRates) {
      activeRates = lookup.entry.aboveRates;
      longContextApplied = true;
    }
    const billableOutput = output + (event.billReasoningAtOutput !== false ? reasoning : 0);
    if (input > 0 && num(activeRates.inputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    if (cacheRead > 0 && num(activeRates.cacheReadTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };
    if (billableOutput > 0 && num(activeRates.outputTokens) === undefined) return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied, matchedModel: lookup.model };

    const cost =
      (input * (activeRates.inputTokens ?? 0) +
        cacheRead * (activeRates.cacheReadTokens ?? 0) +
        billableOutput * (activeRates.outputTokens ?? 0)) / 1e6;

    return { costUsd: cost, unpriced: false, tier: "standard", longContextApplied, matchedModel: lookup.model };
  }

  return { costUsd: undefined, unpriced: true, tier: "standard", longContextApplied: false, matchedModel: undefined };
}

export function priceModelMap(client, modelsMap, catalog = loadRatesCatalog()) {
  if (!modelsMap || typeof modelsMap !== "object") {
    return { totalCost: undefined, coveredUsd: 0, unpricedModels: [], status: "partial" };
  }
  let coveredUsd = 0;
  let anyPriced = false;
  const unpricedModels = [];

  for (const [model, counts] of Object.entries(modelsMap)) {
    const priced = priceUsageEvent(client, { model, ...counts }, catalog);
    if (priced.unpriced || priced.costUsd === undefined) {
      unpricedModels.push(model);
    } else {
      counts.estimatedUsd = priced.costUsd;
      coveredUsd += priced.costUsd;
      anyPriced = true;
    }
  }

  const complete = unpricedModels.length === 0 && Object.keys(modelsMap).length > 0;
  return {
    totalCost: complete ? coveredUsd : undefined,
    coveredUsd: anyPriced ? coveredUsd : undefined,
    unpricedModels,
    status: complete ? "complete" : "partial",
  };
}
