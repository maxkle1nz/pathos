import { loadQuota, quotaEntries, windowLabel } from "./usage-quota.mjs";
import { nativeUsage } from "./usage-native.mjs";
import { computePace, lowQuotaAlerts, paceLabel } from "./usage-pace.mjs";

const ENGINES = ["claude", "codex", "antigravity"];

const HELP = `Usage:
  pathos usage pace [--client claude|codex|antigravity] [--json]

Compare quota use with elapsed time in each renewal window. Without --client, all three engines are shown.
Pool accounts (Claude, Codex) get their own lines; one without a reading shows "sem leitura".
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

// Live readers already used by the PANORAMA panel. Returns { quota, reason } where reason explains a missing reading.
export async function readQuotaLive(client, now = Date.now()) {
  if (client === "claude") return { quota: loadQuota(client, now), reason: "sem cache do statusline" };
  if (client === "codex") {
    try {
      const { readCodexSessions } = await import("./panorama-codex.mjs");
      const quota = readCodexSessions({ now, quotaFreshMs: Infinity }).quota;
      if (quota && Object.keys(quota).length) return { quota };
    } catch { /* fall through to the cache */ }
    return { quota: loadQuota(client, now), reason: "sem amostra recente nas sessões" };
  }
  try {
    const { probeAntigravityQuota, parseGeminiQuotaRaw } = await import("./panorama-model.mjs");
    const probe = await probeAntigravityQuota({});
    const quota = probe.raw ? parseGeminiQuotaRaw(probe.raw, probe.observedAtMs) : null;
    if (quota) return { quota };
    const cached = loadQuota(client, now);
    return { quota: cached, reason: probe.error ?? "resposta sem buckets" };
  } catch (error) {
    return { quota: loadQuota(client, now), reason: "indisponível" };
  }
}

// One pace report per pool account (Claude and Codex). An account without a cached reading stays "sem leitura".
export async function readAccountPaces(clients, { now = Date.now(), timeZone, env = process.env, readQuotaFn } = {}) {
  const { loadPoolConfig, readAccountQuota } = await import("./pool.mjs");
  const read = readQuotaFn ?? readAccountQuota;
  let config = { claude: [], codex: [] };
  try { config = loadPoolConfig(env); } catch { /* unreadable pool config: no per-account rows */ }
  const out = [];
  for (const client of clients.filter((name) => name === "claude" || name === "codex")) {
    for (const account of config[client] ?? []) {
      if (account.paid) continue;
      let quota = null;
      try { quota = read(client, account.home, now, env, { ignoreExpired: true })?.quota ?? null; } catch { /* keep sem leitura */ }
      const windows = quota ? buildPaceReport(quota, { now, timeZone }).windows : [];
      out.push({ client, account: account.name, status: windows.length ? "lida" : "sem leitura", windows });
    }
  }
  return out;
}

export async function readQuotas(now = Date.now()) {
  const quotas = {};
  const reasons = {};
  await Promise.all(ENGINES.map(async (name) => {
    const { quota, reason } = await readQuotaLive(name, now);
    quotas[name] = quota;
    if (!quota && reason) reasons[name] = reason;
  }));
  return { quotas, reasons };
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

export async function runUsagePaceCli(args = {}, { now = Date.now(), timeZone } = {}) {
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
  const { quotas, reasons } = await readQuotas(now);
  const windows = clients.flatMap((name) =>
    buildPaceReport(quotas[name], { now, timeZone }).windows.map((item) => ({ client: name, ...item })));
  const accounts = await readAccountPaces(clients, { now, timeZone });
  const report = { schema: "pathos-usage-pace-v1", client: args.client ?? null, windows, accounts, lowQuota: lowQuotaAlerts(quotas), reasons };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }
  const lines = clients.flatMap((name) => {
    const own = windows.filter((item) => item.client === name);
    if (!own.length) return [name + ": sem leitura (" + (reasons[name] ?? "sem dados") + ")"];
    return own.map((item) => {
      if (item.state === "sem leitura") return name + " " + item.label + ": sem leitura";
      const pace = (item.pace >= 0 ? "+" : "") + Math.round(item.pace) + "%";
      return name + " " + item.label + ": " + item.state + " (ritmo " + pace + ")" + (item.marker ? " · " + item.marker : "");
    });
  });
  const accountLines = accounts.flatMap((item) => {
    const name = item.client + "/" + item.account;
    if (!item.windows.length) return [name + ": sem leitura"];
    return item.windows.map((w) => w.state === "sem leitura" ? name + " " + w.label + ": sem leitura"
      : name + " " + w.label + ": " + w.state + " (ritmo " + (w.pace >= 0 ? "+" : "") + Math.round(w.pace) + "%)");
  });
  if (accountLines.length) lines.push("Por conta do pool:", ...accountLines);
  console.log([...lines, ...report.lowQuota.map((alert) => alert.line)].join("\n"));
  return report;
}
