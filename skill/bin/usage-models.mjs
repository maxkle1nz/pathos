import { loadRatesCatalog } from "./usage-prices.mjs";
import { lowQuotaAlerts } from "./usage-pace.mjs";
import { readQuota } from "./usage-pace-cli.mjs";

export const MODELS_SCHEMA = "pathos-usage-models-v1";
const CLIENTS = ["claude", "codex", "antigravity"];

export const USAGE_MODELS_HELP = `pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]

Lists models with their line, standard price (USD per 1M input and output
tokens) and what each one is best for, from cheapest to most expensive.

  --client  Only one client (default: all three).
  --task    Keep models whose bestFor mentions this word (e.g. code, summary).
  --all     Include legacy models and models without bestFor.
  --json    Machine-readable output (schema: "${MODELS_SCHEMA}").`;

function isLegacy(bestFor) {
  return typeof bestFor !== "string" || !bestFor.trim() || bestFor.trim().toLowerCase() === "legacy";
}

function standardRates(client, entry) {
  if (client === "codex" && (Object.hasOwn(entry, "standard") || Object.hasOwn(entry, "fast"))) return entry.standard;
  return entry;
}

export function listModels({ client, task, all = false } = {}, catalog = loadRatesCatalog()) {
  if (client !== undefined && !CLIENTS.includes(client)) {
    throw new Error(`Unknown client "${client}". Use claude, codex or antigravity.`);
  }
  if (task !== undefined && (typeof task !== "string" || !task.trim())) throw new Error("--task needs a word.");
  const needle = task?.trim().toLowerCase();
  const models = [];
  for (const name of client ? [client] : CLIENTS) {
    for (const [model, entry] of Object.entries(catalog.clients?.[name] ?? {})) {
      if (!entry || typeof entry !== "object") continue;
      const bestFor = typeof entry.bestFor === "string" ? entry.bestFor : undefined;
      if (!all && isLegacy(bestFor)) continue;
      if (needle && !(bestFor ?? "").toLowerCase().includes(needle)) continue;
      const rates = standardRates(name, entry);
      const inputUsd = typeof rates?.inputTokens === "number" ? rates.inputTokens : undefined;
      const outputUsd = typeof rates?.outputTokens === "number" ? rates.outputTokens : undefined;
      models.push({ client: name, model, line: entry.line ?? null, inputUsd: inputUsd ?? null, outputUsd: outputUsd ?? null, bestFor: bestFor ?? null });
    }
  }
  const cost = (m) => (m.inputUsd ?? Infinity) + (m.outputUsd ?? Infinity);
  models.sort((a, b) => cost(a) - cost(b) || (a.outputUsd ?? 0) - (b.outputUsd ?? 0) || a.model.localeCompare(b.model));
  return {
    schema: MODELS_SCHEMA,
    catalog: catalog.id,
    pricingSource: catalog.pricingSource ?? null,
    pricingDate: catalog.pricingDate ?? catalog.verifiedOn ?? null,
    unit: "USD per 1M tokens, standard tier",
    filters: { client: client ?? null, task: task ?? null, all: Boolean(all) },
    models,
  };
}

function money(value) {
  return value === null ? "-" : "$" + value;
}

function formatPricingFooter(result) {
  const source = result.pricingSource ?? result.catalog ?? "bundled catalog";
  const date = result.pricingDate ?? "unknown";
  return `Prices: ${source} (${date})`;
}

export function formatModels(result) {
  const footer = formatPricingFooter(result);
  if (!result.models.length) return `No models match.\n\n${footer}`;
  const rows = [["Client", "Model", "Line", "In/1M", "Out/1M", "Best for"]];
  for (const m of result.models) rows.push([m.client, m.model, m.line ?? "-", money(m.inputUsd), money(m.outputUsd), m.bestFor ?? "-"]);
  const widths = rows[0].slice(0, -1).map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const table = rows.map((r) => r.map((cell, i) => (i < widths.length ? cell.padEnd(widths[i]) : cell)).join("  ").trimEnd()).join("\n");
  return `${table}\n\n${footer}`;
}

export function runUsageModelsCli(args, out = console.log) {
  if (args.help) {
    out(USAGE_MODELS_HELP);
    return;
  }
  if (args.project !== undefined) throw new Error("--project is not supported for usage models.");
  const result = listModels({ client: args.client, task: args.task, all: Boolean(args.all) });
  const lowQuota = lowQuotaAlerts(Object.fromEntries(CLIENTS.map((name) => [name, safeQuota(name)])));
  if (args.json) out(JSON.stringify({ ...result, lowQuota }, null, 2));
  else out([formatModels(result), ...lowQuota.map((alert) => alert.line)].join("\n"));
}

function safeQuota(name) {
  try { return readQuota(name); } catch { return undefined; }
}
