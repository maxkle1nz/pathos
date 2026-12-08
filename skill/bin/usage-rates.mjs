import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadBundledCatalog, loadRatesCatalog, ratesOverridePath } from "./usage-prices.mjs";

export const LITELLM_CATALOG_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
export const RATES_UPDATE_SCHEMA = "pathos-usage-rates-update-v1";
const CLIENTS = ["claude", "antigravity", "codex"];

export const USAGE_RATES_HELP = `pathos usage rates update [--dry-run] [--json] [--source <url|file>]

Fetches the public LiteLLM pricing catalog (GET only, sends nothing from your
machine) or reads a local JSON file, compares against active rates, and saves
changed prices to <PATHOS_MEMORY_HOME>/usage-rates.override.json.

  --dry-run   Show the comparison table without writing the override file.
  --source    Local JSON file or custom HTTP(S) URL (default: LiteLLM catalog).
  --json      Machine-readable output (schema: "${RATES_UPDATE_SCHEMA}").

Example:
  pathos usage rates update --dry-run`;

function rateNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function perMillion(perToken) {
  const n = rateNumber(perToken);
  return n === undefined ? undefined : Number((n * 1e6).toFixed(9));
}

function candidateLiteLlmKeys(client, modelId) {
  if (client === "claude") return [modelId, `anthropic/${modelId}`];
  if (client === "antigravity") return [`gemini/${modelId}`, modelId, `google/${modelId}`];
  if (client === "codex") return [modelId, `openai/${modelId}`];
  return [modelId];
}

export function findLiteLlmEntry(client, modelId, litellmCatalog) {
  if (!litellmCatalog || typeof litellmCatalog !== "object") return null;
  for (const key of candidateLiteLlmKeys(client, modelId)) {
    if (!Object.hasOwn(litellmCatalog, key)) continue;
    const entry = litellmCatalog[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (rateNumber(entry.input_cost_per_token) === undefined && rateNumber(entry.output_cost_per_token) === undefined) {
      continue;
    }
    return { key, entry };
  }
  return null;
}

function extractFlatRates(entry, suffix = "") {
  const mapped = {
    inputTokens: perMillion(entry[`input_cost_per_token${suffix}`]),
    cacheReadTokens: perMillion(entry[`cache_read_input_token_cost${suffix}`]),
    cacheCreationTokens: perMillion(entry[`cache_creation_input_token_cost${suffix}`]),
    cacheCreation1hTokens: perMillion(entry[`cache_creation_input_token_cost_above_1hr${suffix}`]),
    outputTokens: perMillion(entry[`output_cost_per_token${suffix}`]),
  };
  return Object.fromEntries(Object.entries(mapped).filter(([, v]) => v !== undefined));
}

export function extractLiteLlmRates(client, baseEntry, litellmEntry) {
  if (client === "codex") {
    const standard = extractFlatRates(litellmEntry, "");
    const fast = extractFlatRates(litellmEntry, "_priority");
    return {
      ...(Object.keys(standard).length ? { standard } : {}),
      ...(Object.keys(fast).length ? { fast } : {}),
    };
  }

  const flat = extractFlatRates(litellmEntry, "");
  let aboveRates;
  if (baseEntry?.aboveContextTokens === 100000) {
    const above = {
      inputTokens: perMillion(litellmEntry.input_cost_per_token_above_100k_tokens),
      cacheReadTokens: perMillion(litellmEntry.cache_read_input_token_cost_above_100k_tokens),
      cacheCreationTokens: perMillion(litellmEntry.cache_creation_input_token_cost_above_100k_tokens),
      cacheCreation1hTokens: perMillion(litellmEntry.cache_creation_input_token_cost_above_1hr_above_100k_tokens),
      outputTokens: perMillion(litellmEntry.output_cost_per_token_above_100k_tokens),
    };
    const cleaned = Object.fromEntries(Object.entries(above).filter(([, v]) => v !== undefined));
    if (Object.keys(cleaned).length) aboveRates = cleaned;
  } else if (baseEntry?.aboveInputTokens === 200000) {
    const above = extractFlatRates(litellmEntry, "_above_200k_tokens");
    if (Object.keys(above).length) aboveRates = above;
  }

  return {
    ...flat,
    ...(aboveRates ? { aboveRates } : {}),
  };
}

function diffModelRates(referenceEntry, incomingRates, client) {
  const changedFields = [];
  const patch = {};

  if (client === "codex") {
    for (const tier of ["standard", "fast"]) {
      const incomingTier = incomingRates[tier];
      if (!incomingTier) continue;
      const refTier = referenceEntry?.[tier] ?? {};
      const tierPatch = {};
      for (const [field, value] of Object.entries(incomingTier)) {
        if (refTier[field] !== value) {
          tierPatch[field] = value;
          changedFields.push(`${tier}.${field}`);
        }
      }
      if (Object.keys(tierPatch).length) patch[tier] = tierPatch;
    }
    return { changed: changedFields.length > 0, changedFields, patch };
  }

  for (const field of ["inputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheCreation1hTokens", "outputTokens"]) {
    const value = incomingRates[field];
    if (value === undefined) continue;
    if (referenceEntry?.[field] !== value) {
      patch[field] = value;
      changedFields.push(field);
    }
  }
  if (incomingRates.aboveRates) {
    const refAbove = referenceEntry?.aboveRates ?? {};
    const abovePatch = {};
    for (const [field, value] of Object.entries(incomingRates.aboveRates)) {
      if (refAbove[field] !== value) {
        abovePatch[field] = value;
        changedFields.push(`aboveRates.${field}`);
      }
    }
    if (Object.keys(abovePatch).length) patch.aboveRates = abovePatch;
  }

  return { changed: changedFields.length > 0, changedFields, patch };
}

export async function loadSourceCatalog(source = LITELLM_CATALOG_URL, { cwd = process.cwd(), fetchFn = fetch } = {}) {
  const target = typeof source === "string" && source.trim() ? source.trim() : LITELLM_CATALOG_URL;
  let rawText;

  if (/^https?:\/\//i.test(target)) {
    let response;
    try {
      response = await fetchFn(target, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new Error(`Failed to fetch LiteLLM catalog from ${target}: ${err.message}`);
    }
    if (!response?.ok) {
      const status = response ? `HTTP ${response.status} ${response.statusText || ""}`.trim() : "no response";
      throw new Error(`Failed to fetch LiteLLM catalog from ${target}: ${status}`);
    }
    try {
      rawText = await response.text();
    } catch (err) {
      throw new Error(`Failed to read LiteLLM catalog response from ${target}: ${err.message}`);
    }
  } else if (target.startsWith("file://")) {
    try {
      rawText = readFileSync(new URL(target), "utf8");
    } catch (err) {
      throw new Error(`Failed to read source file ${target}: ${err.message}`);
    }
  } else {
    const filePath = resolve(cwd, target);
    if (!existsSync(filePath)) {
      throw new Error(`Source file not found: ${target}`);
    }
    try {
      rawText = readFileSync(filePath, "utf8");
    } catch (err) {
      throw new Error(`Failed to read source file ${target}: ${err.message}`);
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON in rates catalog (${target}): ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid rates catalog format (${target}): expected a JSON object.`);
  }
  return { source: target, data: parsed };
}

function summarizeEntry(client, entry) {
  if (!entry || typeof entry !== "object") return null;
  if (client === "codex") {
    const out = {};
    if (entry.standard) out.standard = { ...entry.standard };
    if (entry.fast) out.fast = { ...entry.fast };
    return out;
  }
  const out = {};
  for (const field of ["inputTokens", "cacheReadTokens", "cacheCreationTokens", "cacheCreation1hTokens", "outputTokens"]) {
    if (entry[field] !== undefined) out[field] = entry[field];
  }
  if (entry.aboveRates) out.aboveRates = { ...entry.aboveRates };
  return out;
}

export async function updateRates({
  dryRun = false,
  source,
  cwd = process.cwd(),
  fetchFn = fetch,
  overridePath,
  now = new Date(),
} = {}) {
  const { source: resolvedSource, data: litellmCatalog } = await loadSourceCatalog(source, { cwd, fetchFn });
  const bundled = loadBundledCatalog();
  const active = loadRatesCatalog(overridePath);
  const targetOverridePath = overridePath || ratesOverridePath();
  const fetchedAt = now instanceof Date ? now.toISOString() : new Date(now).toISOString();

  const rows = [];
  const missing = [];
  const overrideClients = { claude: {}, antigravity: {}, codex: {} };

  for (const client of CLIENTS) {
    const bundledModels = bundled.clients[client] ?? {};
    const activeModels = active.clients[client] ?? {};
    for (const [model, bundledEntry] of Object.entries(bundledModels)) {
      const activeEntry = activeModels[model] ?? bundledEntry;
      const match = findLiteLlmEntry(client, model, litellmCatalog);
      if (!match) {
        missing.push({
          client,
          model,
          legacy: typeof bundledEntry.bestFor !== "string" || !bundledEntry.bestFor.trim() || bundledEntry.bestFor.trim().toLowerCase() === "legacy",
          current: summarizeEntry(client, activeEntry),
        });
        continue;
      }

      const incoming = extractLiteLlmRates(client, bundledEntry, match.entry);
      const activeDiff = diffModelRates(activeEntry, incoming, client);
      const bundledDiff = diffModelRates(bundledEntry, incoming, client);
      if (bundledDiff.changed) {
        overrideClients[client][model] = bundledDiff.patch;
      }

      rows.push({
        client,
        model,
        litellmKey: match.key,
        legacy: typeof bundledEntry.bestFor !== "string" || !bundledEntry.bestFor.trim() || bundledEntry.bestFor.trim().toLowerCase() === "legacy",
        current: summarizeEntry(client, activeEntry),
        litellm: incoming,
        changed: activeDiff.changed,
        changedFields: activeDiff.changedFields,
      });
    }
  }

  const overridePayload = {
    id: "litellm",
    source: resolvedSource,
    fetchedAt,
    ...overrideClients,
  };

  let wrote = false;
  if (!dryRun) {
    mkdirSync(dirname(targetOverridePath), { recursive: true, mode: 0o700 });
    const tempPath = `${targetOverridePath}.${process.pid}.tmp`;
    writeFileSync(tempPath, JSON.stringify(overridePayload, null, 2) + "\n", { mode: 0o600 });
    renameSync(tempPath, targetOverridePath);
    wrote = true;
  }

  const changedCount = rows.filter((r) => r.changed).length;
  return {
    schema: RATES_UPDATE_SCHEMA,
    dryRun: Boolean(dryRun),
    source: resolvedSource,
    fetchedAt,
    overridePath: targetOverridePath,
    wrote,
    summary: {
      total: rows.length + missing.length,
      covered: rows.length,
      missing: missing.length,
      changed: changedCount,
    },
    rows,
    missing,
  };
}

function money(val) {
  return val === undefined ? "-" : `$${val}`;
}

function formatPriceCell(client, rates) {
  if (!rates) return "-";
  const std = client === "codex" ? rates.standard : rates;
  if (!std) return "-";
  const extras = [];
  if (std.cacheReadTokens !== undefined) extras.push(`cr ${money(std.cacheReadTokens)}`);
  if (std.cacheCreationTokens !== undefined) extras.push(`cw ${money(std.cacheCreationTokens)}`);
  if (std.cacheCreation1hTokens !== undefined) extras.push(`1h ${money(std.cacheCreation1hTokens)}`);
  if (client === "codex" && rates.fast) {
    extras.push(`fast ${money(rates.fast.inputTokens)}/${money(rates.fast.outputTokens)}`);
  }
  const base = `${money(std.inputTokens)}/${money(std.outputTokens)}`;
  return extras.length ? `${base} (${extras.join(", ")})` : base;
}

export function formatRatesUpdate(result) {
  const out = [];
  out.push(`PATHOS · LiteLLM Rates Update (${result.dryRun ? "dry-run" : "applied"})`);
  out.push(`Source: ${result.source}`);
  out.push(`Date: ${result.fetchedAt}`);
  out.push("");

  if (result.rows.length) {
    const headers = ["Client", "Model", "Our Price ($/1M)", "LiteLLM Price ($/1M)", "Changed?"];
    const tableRows = result.rows.map((r) => [
      r.client,
      r.model,
      formatPriceCell(r.client, r.current),
      formatPriceCell(r.client, r.litellm),
      r.changed ? `yes (${r.changedFields.join(", ")})` : "no",
    ]);
    const widths = headers.map((h, i) => Math.max(h.length, ...tableRows.map((row) => row[i].length)));
    const render = (cells) => cells.map((cell, i) => (i < widths.length - 1 ? cell.padEnd(widths[i]) : cell)).join("  ");
    out.push(render(headers));
    out.push(widths.map((w) => "-".repeat(w)).join("  "));
    for (const row of tableRows) out.push(render(row));
  } else {
    out.push("No catalog models matched.");
  }

  if (result.missing.length) {
    out.push("");
    out.push(`Models not found in LiteLLM (${result.missing.length}; kept current prices):`);
    for (const item of result.missing) {
      out.push(`  - ${item.client}: ${item.model} (${formatPriceCell(item.client, item.current)})`);
    }
  }

  out.push("");
  out.push(
    `Coverage: ${result.summary.covered}/${result.summary.total} models` +
    ` · Changed: ${result.summary.changed}` +
    ` · Missing: ${result.summary.missing}`,
  );
  out.push(
    result.wrote
      ? `Saved override: ${result.overridePath}`
      : "Dry run only; no override file written.",
  );
  return out.join("\n");
}

const ALLOWED_FLAGS = new Set(["_", "help", "dryRun", "json", "source"]);

export async function runUsageRatesCli(args, out = console.log) {
  if (args.project !== undefined) {
    throw new Error("--project is not supported for usage rates.");
  }
  const action = args._?.[2];
  if (!action || args.help) {
    out(USAGE_RATES_HELP);
    return;
  }
  if (action !== "update") {
    throw new Error(`Unknown usage rates subcommand "${action}". Use: pathos usage rates update [--dry-run] [--json] [--source <url|file>]`);
  }
  for (const key of Object.keys(args)) {
    if (args[key] !== undefined && !ALLOWED_FLAGS.has(key)) {
      const flag = "--" + key.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      throw new Error(`Unknown flag: ${flag}. Usage: pathos usage rates update [--dry-run] [--json] [--source <url|file>]`);
    }
  }
  if (args.source === true || (args.source !== undefined && (typeof args.source !== "string" || !args.source.trim()))) {
    throw new Error("--source requires a URL or file path.");
  }

  const result = await updateRates({
    dryRun: Boolean(args.dryRun),
    source: args.source,
  });
  out(args.json ? JSON.stringify(result, null, 2) : formatRatesUpdate(result));
}
