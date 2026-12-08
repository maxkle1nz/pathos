import { loadQuota, quotaEntries, windowLabel } from "./usage-quota.mjs";
import { nativeUsage } from "./usage-native.mjs";
import { computePace, lowQuotaAlerts, paceLabel } from "./usage-pace.mjs";

const ENGINES = ["claude", "codex", "antigravity"];

const HELP = `Usage:
  pathos usage pace [--client claude|codex|antigravity] [--json]

Compare quota use with elapsed time in each renewal window. Without --client, all three engines are shown.
Any engine with less than 15% quota left is flagged: "cota baixa: <engine> X%".
JSON schema: pathos-usage-pace-v1`;

export function buildPaceReport(quota, { now = Date.now(), timeZone } = {}) {
  const windows = quotaEntries(quota).map(([name, entry]) => {
    const result = computePace({
      usedPercent: entry.usedPercent,
      resetsAt: Number.isFinite(entry.resetsAt) ? entry.resetsAt * 1000 : undefined,
      windowMs: Number.isFinite(entry.windowMinutes) ? entry.windowMinutes * 60_000 : undefined,
      now,
    });
    return {
      name,
      label: windowLabel(entry, name),
      ...result,
      marker: paceLabel(result, now, timeZone),
    };
  });
  return { schema: "pathos-usage-pace-v1", windows };
}

export function readQuota(client, now = Date.now()) {
  if (client !== "codex") return loadQuota(client, now);
  try {
    const reading = nativeUsage({ client });
    if (reading.quota && Object.keys(reading.quota).length) return reading.quota;
  } catch {
    // The Codex session may not be available in this process; the account-wide cache remains a valid fallback.
  }
  return loadQuota(client, now);
}

export function runUsagePaceCli(args = {}, { now = Date.now(), timeZone } = {}) {
  const positional = args._?.slice(2) ?? [];
  if (positional.length) throw new Error("Unexpected argument. Usage: pathos usage pace [--client claude|codex|antigravity] [--json]");
  const unknown = Object.keys(args).filter((key) => !["_", "client", "json", "help"].includes(key));
  if (unknown.length) throw new Error("Unknown option: --" + unknown[0].replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()));
  if (args.client !== undefined && !ENGINES.includes(args.client)) throw new Error("Unsupported client. Choose claude, codex or antigravity.");
  if (args.help) {
    console.log(HELP);
    return;
  }

  const clients = args.client ? [args.client] : ENGINES;
  const quotas = Object.fromEntries(ENGINES.map((name) => [name, readQuota(name, now)]));
  const windows = clients.flatMap((name) =>
    buildPaceReport(quotas[name], { now, timeZone }).windows.map((item) => ({ client: name, ...item })));
  const report = { schema: "pathos-usage-pace-v1", client: args.client ?? null, windows, lowQuota: lowQuotaAlerts(quotas) };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }
  const lines = clients.flatMap((name) => {
    const own = windows.filter((item) => item.client === name);
    if (!own.length) return [name + ": sem leitura de cota"];
    return own.map((item) => {
      if (item.state === "sem leitura") return name + " " + item.label + ": sem leitura";
      const pace = (item.pace >= 0 ? "+" : "") + Math.round(item.pace) + "%";
      return name + " " + item.label + ": " + item.state + " (ritmo " + pace + ")" + (item.marker ? " · " + item.marker : "");
    });
  });
  console.log([...lines, ...report.lowQuota.map((alert) => alert.line)].join("\n"));
  return report;
}
