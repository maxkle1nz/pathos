/**
 * PATHOS PANORAMA — Aba Gastos (Consumo).
 *
 * Arquitetura:
 * - Tokens, custos e sessões por período lidos exclusivamente via
 *   `pathos usage report --daily|--session --since ... --until ... --json`
 *   (schema `pathos-usage-report-v1`) com 4 chamadas em paralelo.
 * - Saldo Cerebras via `headlightBudget` / `headlightCost` (ou `budget.json`/`costs.jsonl`).
 * - Contexto e cotas (Claude, Antigravity Gemini + Claude/GPT, Codex) dos dados do modelo.
 * - Cache assíncrono de 60 s no servidor, sem nunca bloquear `/data.json`.
 */

import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { formatNumber, formatTime, formatWeekdayShort, t } from "./panorama-i18n.mjs";
import { getQuotaAlertPercent } from "./panorama-config.mjs";

const execFileAsync = promisify(execFile);

export const GASTOS_CACHE_MS = 60_000;
export const DEFAULT_AUTOCOMPACT_TOKENS = 280_000;
export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
const PATHOS_USAGE_TIMEOUT_MS = 25_000;

export function resolvePathosCli({ pathosCli, env = process.env, homeDir = homedir(), bundled = true } = {}) {
  if (pathosCli !== undefined) {
    return typeof pathosCli === "string" && pathosCli.trim() && existsSync(pathosCli.trim())
      ? pathosCli.trim()
      : null;
  }
  const envCli = typeof env?.PATHOS_CLI === "string" ? env.PATHOS_CLI.trim() : "";
  if (envCli) {
    return existsSync(envCli) ? envCli : null;
  }
  const candidates = [
    join(homeDir, ".codex", "skills", "pathos", "bin", "pathos.mjs"),
    join(homeDir, ".claude", "skills", "pathos", "bin", "pathos.mjs"),
  ];
  // Cópia empacotada junto deste módulo (instalação pública do PATHOS), como último recurso.
  if (bundled) candidates.push(fileURLToPath(new URL("./pathos.mjs", import.meta.url)));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export const DEFAULT_PATHOS_CLI = resolvePathosCli();

let gastosCache = {
  value: null,
  at: 0,
  inflight: null,
  lastError: null,
};

export function clearGastosCache() {
  gastosCache = { value: null, at: 0, inflight: null, lastError: null };
}

function escHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

export function formatUsd(value, { signed = false } = {}) {
  if (!Number.isFinite(value)) return t("common.noRate");
  const abs = Math.abs(value);
  const maxDecimals = abs > 0 && abs < 0.01 ? 4 : 2;
  const formatted = formatNumber(abs, {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
  if (signed) {
    return `${value < 0 ? "−" : "+"}US$ ${formatted}`;
  }
  return `${value < 0 ? "−" : ""}US$ ${formatted}`;
}

export function formatUsdCompact(value) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const formatted = formatNumber(abs, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${value < 0 ? "−" : ""}${formatted}`;
}

// Compatibilidade com consumidores e testes existentes; os formatadores agora
// respeitam o locale ativo do módulo i18n.
export const formatUsdPt = formatUsd;
export const formatUsdCompactPt = formatUsdCompact;

export function formatTokensCompact(value) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1e9) {
    return `${formatNumber(value / 1e9, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}B`;
  }
  if (abs >= 1e6) {
    return `${formatNumber(value / 1e6, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
  }
  if (abs >= 1e3) {
    return `${formatNumber(Math.round(value / 1e3))}k`;
  }
  return formatNumber(Math.round(value));
}

export function formatIntPt(value) {
  return Number.isFinite(value) ? formatNumber(Math.round(value)) : "—";
}

function toLocalDateStr(isoOrMs, timeZone = DEFAULT_TIMEZONE) {
  if (typeof isoOrMs === "string" && /^\d{4}-\d{2}-\d{2}$/.test(isoOrMs.trim())) {
    return isoOrMs.trim();
  }
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString("en-CA", { timeZone });
}

function toClockStr(isoOrMs, timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  return formatTime(ms, timeZone);
}

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function normalizeClientKey(raw) {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("claude")) return "claude";
  if (s.includes("antigravity") || s === "agy" || s.includes("gemini")) return "antigravity";
  if (s.includes("codex") || s.includes("openai") || s.includes("gpt")) return "codex";
  return s || "outro";
}

function shortClientLabel(client) {
  if (client === "claude") return "Cla";
  if (client === "antigravity") return "AGY";
  if (client === "codex") return "Codex";
  return client || "—";
}

function shortSessionUuid(rawId) {
  const str = String(rawId ?? "");
  const m = str.match(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.jsonl)?$/i);
  if (m) return m[1];
  const tail = str.split(/[\\/]/).at(-1) ?? str;
  return tail.slice(0, 8);
}

function extractSessionUuid(rawId) {
  const str = String(rawId ?? "");
  const m = str.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl)?$/i);
  return m ? m[1].toLowerCase() : str.toLowerCase();
}

function computeCacheHitPercent({ inputTokens = 0, cacheReadTokens = 0, cacheCreationTokens = 0 }) {
  const denom = (Number(inputTokens) || 0) + (Number(cacheReadTokens) || 0) + (Number(cacheCreationTokens) || 0);
  if (denom <= 0) return null;
  return Math.min(100, Math.max(0, Math.round(((Number(cacheReadTokens) || 0) / denom) * 100)));
}

// ---------- Saldo Cerebras (headlight budget / cost) ----------

export function readHeadlightState({
  headlightHomeDir,
  headlightBudgetFn,
  headlightCostFn,
} = {}) {
  try {
    if (typeof headlightBudgetFn === "function" || typeof headlightCostFn === "function") {
      const budget = typeof headlightBudgetFn === "function" ? headlightBudgetFn({}) : null;
      const costReport = typeof headlightCostFn === "function" ? headlightCostFn({}) : null;
      const b = budget?.configured ? budget : costReport?.budget ?? null;
      const calls = Number.isFinite(costReport?.calls) ? costReport.calls : null;
      if (!b && calls === null) return { available: false, configured: false };
      return {
        available: true,
        configured: Boolean(b),
        creditUSD: Number.isFinite(b?.creditUSD) ? b.creditUSD : null,
        spentSinceUSD: Number.isFinite(b?.spentSinceUSD)
          ? b.spentSinceUSD
          : Number.isFinite(costReport?.totalCostUSD)
            ? costReport.totalCostUSD
            : null,
        remainingUSD: Number.isFinite(b?.remainingUSD) ? b.remainingUSD : null,
        calls,
        lowBalance: Boolean(b?.lowBalance),
      };
    }

    const baseMemoryHome =
      process.env.PATHOS_MEMORY_HOME ||
      join(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory");
    const dir = headlightHomeDir || join(baseMemoryHome, "headlights");
    const budgetFile = join(dir, "budget.json");
    const costsFile = join(dir, "costs.jsonl");

    let budget = null;
    if (existsSync(budgetFile)) {
      try {
        const parsed = JSON.parse(readFileSync(budgetFile, "utf8"));
        if (
          parsed &&
          typeof parsed.creditUSD === "number" &&
          Number.isFinite(parsed.creditUSD) &&
          typeof parsed.at === "string" &&
          Number.isFinite(Date.parse(parsed.at))
        ) {
          budget = parsed;
        }
      } catch {
        budget = null;
      }
    }

    const entries = [];
    if (existsSync(costsFile)) {
      const lines = readFileSync(costsFile, "utf8").split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const item = JSON.parse(line);
          if (item && typeof item.at === "string" && Number.isFinite(Number(item.costUSD))) {
            entries.push({ at: item.at, costUSD: Number(item.costUSD) });
          }
        } catch {
          // Ignora linha malformada
        }
      }
    }

    // Inclui arquivos históricos headlight-*.json não presentes em costs.jsonl (mesma regra de memory-headlight.mjs)
    if (existsSync(dir)) {
      for (const name of readdirSync(dir)) {
        if (!/^headlight-.*\.json$/i.test(name)) continue;
        try {
          const data = JSON.parse(readFileSync(join(dir, name), "utf8"));
          const c = Number(data?.usage?.costUSD);
          if (!Number.isFinite(c) || c < 0) continue;
          const at = typeof data.at === "string" ? data.at : "";
          if (!at || !Number.isFinite(Date.parse(at))) continue;
          const atMs = Date.parse(at);
          const dup = entries.some((e) => Math.abs(Date.parse(e.at) - atMs) <= 5000);
          if (!dup) entries.push({ at, costUSD: c });
        } catch {
          // Ignora arquivo legado inválido
        }
      }
    }

    if (!budget && entries.length === 0) {
      return { available: false, configured: false };
    }

    const calls = entries.length;
    if (!budget) {
      const totalSpent = entries.reduce((sum, e) => sum + e.costUSD, 0);
      return {
        available: true,
        configured: false,
        creditUSD: null,
        spentSinceUSD: Number(totalSpent.toFixed(6)),
        remainingUSD: null,
        calls,
        lowBalance: false,
      };
    }

    const sinceMs = Date.parse(budget.at);
    const spentSinceUSD = entries
      .filter((e) => Date.parse(e.at) >= sinceMs)
      .reduce((sum, e) => sum + e.costUSD, 0);
    const remainingUSD = budget.creditUSD - spentSinceUSD;

    return {
      available: true,
      configured: true,
      creditUSD: Number(budget.creditUSD.toFixed(6)),
      spentSinceUSD: Number(spentSinceUSD.toFixed(6)),
      remainingUSD: Number(remainingUSD.toFixed(6)),
      calls,
      lowBalance: remainingUSD < 5,
    };
  } catch {
    return { available: false, configured: false };
  }
}

// ---------- Cotas Antigravity completas (Gemini + Claude/GPT) ----------

export function parseAgyAllQuotaGroups(raw, now = Date.now()) {
  const root = raw?.raw?.response ?? raw?.response ?? raw?.raw ?? raw;
  const groups = Array.isArray(root?.groups) ? root.groups : null;
  if (!groups || !groups.length) return null;

  const extractGroup = (matcher) => {
    const grp = groups.find(matcher);
    if (!grp || !Array.isArray(grp.buckets)) return null;
    const out = {};
    for (const b of grp.buckets) {
      if (!b || typeof b !== "object") continue;
      const win = String(b.window ?? "").toLowerCase();
      const id = String(b.bucketId ?? "");
      const kind = win === "5h" || /5h/i.test(id) ? "h5" : win === "weekly" || /weekly/i.test(id) ? "weekly" : null;
      if (!kind) continue;
      const remaining = Number.isFinite(b.remainingFraction) ? Math.min(1, Math.max(0, b.remainingFraction)) : 0;
      const usedPercent = Math.min(100, Math.max(0, Math.round((1 - remaining) * 100)));
      const resetMs = typeof b.resetTime === "string" ? Date.parse(b.resetTime) : NaN;
      out[kind] = {
        usedPercent,
        resetsAt: Number.isFinite(resetMs) ? Math.round(resetMs / 1000) : null,
        observedAt: Math.round(now / 1000),
      };
    }
    return Object.keys(out).length ? out : null;
  };

  const gemini = extractGroup(
    (g) => /gemini/i.test(String(g?.displayName ?? "")) ||
      (Array.isArray(g?.buckets) && g.buckets.some((b) => /^gemini/i.test(String(b?.bucketId ?? ""))))
  );
  const thirdParty = extractGroup(
    (g) => /claude|gpt|3p/i.test(String(g?.displayName ?? "")) ||
      (Array.isArray(g?.buckets) && g.buckets.some((b) => /^3p/i.test(String(b?.bucketId ?? ""))))
  );
  return { gemini, thirdParty };
}

// ---------- Índices auxiliares de títulos locais (somente leitura) ----------

function getForbiddenNames(homeDir = homedir(), env = process.env) {
  const set = new Set();
  const base = basename(String(homeDir || "").replace(/[\\/]+$/, ""));
  for (const raw of [base, env?.USERNAME, env?.USER]) {
    const clean = String(raw ?? "").trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

function isDriveOrPathNoise(text) {
  const s = text.trim();
  if (!s) return true;
  if (/^[A-Za-z]:?[\\/]*$/.test(s)) return true;
  if (/^[A-Za-z]--$/i.test(s)) return true;
  if (/^[A-Za-z]--Users-[^-]+$/i.test(s)) return true;
  return false;
}

export function sanitizeSessionCandidate(value, { forbiddenNames = getForbiddenNames(), allowClientName = false } = {}) {
  if (typeof value !== "string") return null;
  let s = value.trim().replace(/\s+/g, " ");
  if (!s) return null;
  if (/[\\/]/.test(s)) {
    const stripped = s.replace(/[\\/]+$/, "");
    s = stripped.split(/[\\/]/).at(-1) ?? "";
  }
  if (!s || isDriveOrPathNoise(s)) return null;
  const lower = s.toLowerCase();
  if (forbiddenNames.has(lower)) return null;
  if (!allowClientName && (lower === "antigravity" || lower === "claude" || lower === "codex")) return null;
  return s;
}

function readCodexTitlesIndex(codexHome = process.env.CODEX_HOME || join(homedir(), ".codex")) {
  const map = new Map();
  try {
    const idxPath = join(codexHome, "session_index.jsonl");
    if (!existsSync(idxPath)) return map;
    const lines = readFileSync(idxPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.id && entry?.thread_name) {
          map.set(String(entry.id).toLowerCase(), String(entry.thread_name).trim());
        }
      } catch {
        // Ignora linha inválida
      }
    }
  } catch {
    // Melhor esforço
  }
  return map;
}

function readClaudeProjectIndex(
  claudeRoot = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects"),
  { homeDir = homedir(), env = process.env } = {}
) {
  const map = new Map();
  const forbiddenNames = getForbiddenNames(homeDir, env);
  try {
    if (!existsSync(claudeRoot)) return map;
    for (const dir of readdirSync(claudeRoot, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const rawSlug = dir.name;
      if (/^[A-Za-z]--$/i.test(rawSlug) || /^[A-Za-z]--Users-[^-]+$/i.test(rawSlug)) {
        continue;
      }
      const extracted = rawSlug.replace(/^[A-Za-z]--(?:Users-[^-]+-)?(?:Projects-)?/i, "");
      const cleanName = sanitizeSessionCandidate(extracted, { forbiddenNames });
      if (!cleanName) continue;
      const dirPath = join(claudeRoot, dir.name);
      let files;
      try {
        files = readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const f of files) {
        if (f.isFile() && f.name.endsWith(".jsonl") && !f.name.startsWith("agent-")) {
          map.set(f.name.slice(0, -".jsonl".length).toLowerCase(), cleanName);
        }
      }
    }
  } catch {
    // Melhor esforço
  }
  return map;
}

// ---------- Adaptador único `readSpend` (contrato pathos-usage-report-v1) ----------

function toCompactYmd(ymd) {
  return String(ymd ?? "").replace(/-/g, "");
}

function resolveCostInfo(acc) {
  const unpricedModels = Array.isArray(acc?.unpricedModels) ? acc.unpricedModels.filter(Boolean) : [];
  const rawCostUsd = Number.isFinite(acc?.costUsd) ? Number(acc.costUsd) : null;
  const rawCovered = Number.isFinite(acc?.coveredUsd) ? Number(acc.coveredUsd) : null;
  const rawStatus = acc?.costStatus;
  const status =
    rawStatus === "complete" || rawStatus === "partial" || rawStatus === "unpriced"
      ? rawStatus
      : unpricedModels.length > 0
        ? (rawCovered !== null && rawCovered > 0 ? "partial" : "unpriced")
        : "complete";

  if (status === "unpriced") {
    return {
      totalCost: null,
      costStatus: "unpriced",
      isPartial: true,
      unpricedModels,
    };
  }
  if (status === "partial") {
    const val =
      rawCovered !== null && rawCovered > 0
        ? rawCovered
        : rawCostUsd !== null && rawCostUsd > 0
          ? rawCostUsd
          : null;
    return {
      totalCost: val,
      costStatus: val === null ? "unpriced" : "partial",
      isPartial: true,
      unpricedModels,
    };
  }
  const completeUsd = rawCostUsd !== null ? rawCostUsd : rawCovered !== null ? rawCovered : 0;
  return {
    totalCost: completeUsd,
    costStatus: "complete",
    isPartial: false,
    unpricedModels,
  };
}

function normalizeDailyRow(row) {
  const byClient = { claude: 0, antigravity: 0, codex: 0 };
  const byClientMeta = {};
  const rawClients = row?.clients ?? {};
  for (const c of ["claude", "antigravity", "codex"]) {
    const cAcc = rawClients[c];
    if (cAcc && typeof cAcc === "object") {
      const info = resolveCostInfo(cAcc);
      byClient[c] = info.totalCost;
      byClientMeta[c] = {
        events: Number(cAcc.events ?? 0),
        totalTokens: Number(cAcc.totalTokens ?? 0),
        ...info,
      };
    } else {
      byClientMeta[c] = {
        events: 0,
        totalTokens: 0,
        totalCost: 0,
        costStatus: "complete",
        isPartial: false,
        unpricedModels: [],
      };
    }
  }
  const costInfo = resolveCostInfo(row);
  return {
    period: String(row?.date ?? row?.period ?? ""),
    events: Number(row?.events ?? 0),
    ...costInfo,
    totalTokens: Number(row?.totalTokens ?? 0),
    inputTokens: Number(row?.inputTokens ?? 0),
    cacheReadTokens: Number(row?.cacheReadTokens ?? 0),
    cacheCreationTokens: Number(row?.cacheCreationTokens ?? 0),
    outputTokens: Number(row?.outputTokens ?? 0),
    reasoningOutputTokens: Number.isFinite(row?.reasoningOutputTokens) ? Number(row.reasoningOutputTokens) : 0,
    byClient,
    byClientMeta,
  };
}

function normalizeSessionRow(s) {
  const client = normalizeClientKey(s?.client);
  const costInfo = resolveCostInfo(s);
  return {
    sessionId: String(s?.sessionId ?? ""),
    client,
    title: typeof s?.title === "string" && s.title.trim() ? s.title.trim() : null,
    project: typeof s?.project === "string" && s.project.trim() ? s.project.trim() : null,
    modelsUsed: Object.keys(s?.models ?? {}),
    firstActivity: s?.firstActivity ?? null,
    lastActivity: s?.lastActivity ?? null,
    events: Number(s?.events ?? 0),
    ...costInfo,
    totalTokens: Number(s?.totalTokens ?? 0),
    inputTokens: Number(s?.inputTokens ?? 0),
    cacheReadTokens: Number(s?.cacheReadTokens ?? 0),
    cacheCreationTokens: Number(s?.cacheCreationTokens ?? 0),
    outputTokens: Number(s?.outputTokens ?? 0),
    reasoningOutputTokens: Number.isFinite(s?.reasoningOutputTokens) ? Number(s.reasoningOutputTokens) : null,
  };
}

export function normalizePeriodPayload(raw, label) {
  const totals = raw?.totals ?? {};
  const totalCostInfo = resolveCostInfo(totals);
  const byClient = {};
  const byClientMeta = {};
  const rawClients = raw?.clients ?? {};
  for (const c of ["claude", "antigravity", "codex"]) {
    const cAcc = rawClients[c] ?? null;
    if (!cAcc || typeof cAcc !== "object") {
      byClient[c] = 0;
      byClientMeta[c] = {
        events: 0,
        totalTokens: 0,
        totalCost: 0,
        costStatus: "complete",
        isPartial: false,
        unpricedModels: [],
      };
    } else {
      const info = resolveCostInfo(cAcc);
      byClient[c] = info.totalCost;
      byClientMeta[c] = {
        events: Number(cAcc.events ?? 0),
        totalTokens: Number(cAcc.totalTokens ?? 0),
        ...info,
      };
    }
  }

  const inputTokens = Number(totals.inputTokens ?? 0);
  const cacheReadTokens = Number(totals.cacheReadTokens ?? 0);
  const cacheCreationTokens = Number(totals.cacheCreationTokens ?? 0);
  const outputTokens = Number(totals.outputTokens ?? 0);
  const reasoningOutputTokens = Number(totals.reasoningOutputTokens ?? 0);
  const totalTokens = Number(totals.totalTokens ?? 0);

  return {
    label,
    events: Number(totals.events ?? 0),
    ...totalCostInfo,
    totalTokens,
    inputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningOutputTokens,
    cacheHitPercent: computeCacheHitPercent({ inputTokens, cacheReadTokens, cacheCreationTokens }),
    byClient,
    byClientMeta,
    sessions: Array.isArray(raw?.rows) ? raw.rows.map(normalizeSessionRow) : [],
  };
}

export async function readSpend({
  now = Date.now(),
  timeZone = DEFAULT_TIMEZONE,
  pathosCli,
  env = process.env,
  homeDir = homedir(),
  cwd,
  timeoutMs = PATHOS_USAGE_TIMEOUT_MS,
  execRunner = execFileAsync,
} = {}) {
  const cliPath = resolvePathosCli({ pathosCli, env, homeDir });
  if (!cliPath) {
    return {
      status: "missing_pathos",
      source: "sem-pathos",
      footerLabel: "sem pathos",
      fetchedAt: now,
      durationMs: 0,
      report: null,
    };
  }

  const todayYmd = toLocalDateStr(now, timeZone);
  const sevenDaysYmd = addDaysYmd(todayYmd, -6);
  const monthStartYmd = `${todayYmd.slice(0, 8)}01`;
  const minSinceYmd = sevenDaysYmd < monthStartYmd ? sevenDaysYmd : monthStartYmd;

  const runReport = async (extraArgs) => {
    const args = [
      "--disable-warning=ExperimentalWarning",
      cliPath,
      "usage",
      "report",
      ...extraArgs,
      "--timezone",
      timeZone,
      "--json",
    ];
    const res = await execRunner(process.execPath, args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    const cleaned = String(res?.stdout ?? "").replace(/^\uFEFF/, "").trim();
    if (!cleaned) {
      throw new Error("Saída vazia do pathos usage report");
    }
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.schema !== "pathos-usage-report-v1") {
      throw new Error("Schema inesperado no pathos usage report");
    }
    return parsed;
  };

  const t0 = Date.now();
  try {
    const [dailyRaw, todayRaw, sevenRaw, monthRaw] = await Promise.all([
      runReport(["--daily", "--since", toCompactYmd(minSinceYmd), "--until", toCompactYmd(todayYmd)]),
      runReport(["--session", "--since", toCompactYmd(todayYmd), "--until", toCompactYmd(todayYmd)]),
      runReport(["--session", "--since", toCompactYmd(sevenDaysYmd), "--until", toCompactYmd(todayYmd)]),
      runReport(["--session", "--since", toCompactYmd(monthStartYmd), "--until", toCompactYmd(todayYmd)]),
    ]);
    const durationMs = Math.max(0, Date.now() - t0);
    const fetchedAt = Date.now();

    const report = {
      schema: "pathos-usage-report-v1",
      source: "pathos-usage-report-v1",
      footerLabel: "pathos usage",
      fetchedAt,
      durationMs,
      timeZone,
      ranges: {
        today: { since: todayYmd, until: todayYmd },
        "7d": { since: sevenDaysYmd, until: todayYmd },
        month: { since: monthStartYmd, until: todayYmd },
      },
      daily: Array.isArray(dailyRaw.rows) ? dailyRaw.rows.map(normalizeDailyRow) : [],
      periods: {
        today: normalizePeriodPayload(todayRaw, t("consumo.period.today")),
        "7d": normalizePeriodPayload(sevenRaw, t("consumo.period.sevenDays")),
        month: normalizePeriodPayload(monthRaw, t("consumo.period.month")),
      },
    };

    return {
      status: "ok",
      source: "pathos-usage-report-v1",
      footerLabel: "pathos usage",
      fetchedAt,
      durationMs,
      report,
    };
  } catch (err) {
    return {
      status: "error",
      source: "erro-pathos",
      footerLabel: "falha ao ler pathos usage",
      error: err?.message ?? t("consumo.reading.unknownError"),
      fetchedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - t0),
      report: null,
    };
  }
}

// ---------- Cache assíncrono de 60 s no servidor ----------

export async function refreshGastosProbe(options = {}) {
  if (gastosCache.inflight) return gastosCache.inflight;
  gastosCache.inflight = (async () => {
    const spend = await readSpend(options);
    const headlight = readHeadlightState(options);
    const codexTitles = Object.fromEntries(readCodexTitlesIndex());
    const claudeProjects = Object.fromEntries(
      readClaudeProjectIndex(undefined, { homeDir: options.homeDir ?? homedir(), env: options.env ?? process.env })
    );
    const snapshot = {
      status: spend.status,
      source: spend.source,
      footerLabel: spend.footerLabel,
      fetchedAt: spend.fetchedAt ?? Date.now(),
      durationMs: Number.isFinite(spend.durationMs) ? spend.durationMs : null,
      report: spend.report,
      headlight,
      codexTitles,
      claudeProjects,
    };
    gastosCache.value = snapshot;
    gastosCache.at = Date.now();
    return snapshot;
  })().finally(() => {
    gastosCache.inflight = null;
  });
  return gastosCache.inflight;
}

export function getGastosProbe(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  if (gastosCache.value && now - gastosCache.at <= GASTOS_CACHE_MS) {
    return gastosCache.value;
  }
  // A one-shot reader (pathos panorama --json/--html) exits right after it
  // prints; starting the four usage-report children there only delays the exit.
  if (options.refresh !== false) refreshGastosProbe(options).catch(() => {});
  if (gastosCache.value) return gastosCache.value;
  return {
    status: "loading",
    source: "loading",
    footerLabel: t("consumo.reading"),
    fetchedAt: null,
    durationMs: null,
    report: null,
    headlight: readHeadlightState(options),
    codexTitles: {},
    claudeProjects: {},
  };
}

// ---------- Montagem pura do modelo da aba Gastos ----------

function buildTitleLookup(raw, probe, forbiddenNames = getForbiddenNames()) {
  const titles = new Map();
  const projects = new Map();

  for (const [id, title] of Object.entries(probe?.codexTitles ?? {})) {
    const clean = sanitizeSessionCandidate(title, { forbiddenNames, allowClientName: true });
    if (clean) titles.set(id.toLowerCase(), clean);
  }
  for (const e of raw?.agyProbe?.ledger ?? []) {
    if (e?.conversationId && e?.title) {
      const clean = sanitizeSessionCandidate(String(e.title), { forbiddenNames, allowClientName: true });
      if (clean) titles.set(String(e.conversationId).toLowerCase(), clean);
    }
  }
  for (const s of raw?.claudeProbe?.sessions ?? []) {
    const k = String(s?.id ?? "").toLowerCase();
    if (!k) continue;
    const cleanTitle = sanitizeSessionCandidate(s.title, { forbiddenNames, allowClientName: true });
    if (cleanTitle && !titles.has(k)) titles.set(k, cleanTitle);
    const cleanProj = sanitizeSessionCandidate(s.project, { forbiddenNames });
    if (cleanProj && !projects.has(k)) projects.set(k, cleanProj);
  }
  for (const s of raw?.codexProbe?.sessions ?? []) {
    const k = String(s?.id ?? "").toLowerCase();
    if (!k) continue;
    const cleanTitle = sanitizeSessionCandidate(s.title, { forbiddenNames, allowClientName: true });
    if (cleanTitle && !titles.has(k)) titles.set(k, cleanTitle);
    const cleanProj = sanitizeSessionCandidate(s.project, { forbiddenNames });
    if (cleanProj && !projects.has(k)) projects.set(k, cleanProj);
  }
  for (const [id, proj] of Object.entries(probe?.claudeProjects ?? {})) {
    const cleanProj = sanitizeSessionCandidate(proj, { forbiddenNames });
    if (cleanProj && !projects.has(id.toLowerCase())) {
      projects.set(id.toLowerCase(), cleanProj);
    }
  }

  return { titles, projects };
}

function isAgyStepInProgress(status) {
  if (status === 1 || status === 2 || status === 8) return true;
  const u = typeof status === "string" ? status.toUpperCase() : "";
  return ["RUNNING", "PENDING", "BUSY", "WAITING", "STREAMING"].includes(u);
}

function isAgyStepFailed(status) {
  if (status === 4 || status === 6 || status === 7) return true;
  const u = typeof status === "string" ? status.toUpperCase() : "";
  return ["ERROR", "CANCELLED", "CANCELED"].includes(u);
}

function pickActiveAgyEntry(raw) {
  const chosen = raw?.agyProbe?.chosen;
  if (chosen && !chosen.deleted && !chosen.reconciled) return chosen;
  const ledger = Array.isArray(raw?.agyProbe?.ledger) ? raw.agyProbe.ledger : [];
  const active = ledger.filter((e) => e && !e.deleted && !e.reconciled);
  if (!active.length) return null;
  return active.reduce((best, cur) => {
    const curMs = cur?.ts ? Date.parse(cur.ts) : NaN;
    const bestMs = best?.ts ? Date.parse(best.ts) : NaN;
    if (!Number.isFinite(curMs)) return best;
    if (!Number.isFinite(bestMs) || curMs >= bestMs) return cur;
    return best;
  }, active[0]);
}

function buildLiveSessionStatesMap(raw, now) {
  const working = new Set();
  for (const s of raw?.claudeProbe?.sessions ?? []) {
    if (s?.state === "working" && s?.id) working.add(extractSessionUuid(s.id));
  }
  for (const s of raw?.codexProbe?.sessions ?? []) {
    if (s?.state === "working" && s?.id) working.add(extractSessionUuid(s.id));
  }
  const agyChosen = pickActiveAgyEntry(raw);
  if (agyChosen?.conversationId && raw?.agyProbe?.status?.daemonUp !== false) {
    const steps = raw?.agyProbe?.show?.steps;
    const lastStep = Array.isArray(steps) ? steps.at(-1) : null;
    const tMeta = raw?.agyProbe?.transcriptMeta ?? null;
    const tLastStep = tMeta?.lastStep ?? null;
    const agyStepActive =
      (lastStep && isAgyStepInProgress(lastStep.status)) ||
      (tLastStep && isAgyStepInProgress(tLastStep.status));
    const agyFailed =
      (lastStep && isAgyStepFailed(lastStep.status)) ||
      (tLastStep && isAgyStepFailed(tLastStep.status));
    const recentCandidates = [
      agyChosen?.ts ? Date.parse(agyChosen.ts) : NaN,
      tMeta?.at ? Date.parse(tMeta.at) : NaN,
      Number.isFinite(tMeta?.mtimeMs) ? tMeta.mtimeMs : NaN,
    ];
    const agyRecent = !agyFailed && recentCandidates.some((ms) => Number.isFinite(ms) && now - ms <= 2 * 60 * 1000);
    if (agyStepActive || agyRecent) {
      working.add(extractSessionUuid(agyChosen.conversationId));
    }
  }
  return working;
}

function buildActiveAgyPlaceholderSession(raw, now, timeZone, forbiddenNames, workingSet) {
  const agyChosen = pickActiveAgyEntry(raw);
  if (!agyChosen?.conversationId) return null;
  const agyUuid = extractSessionUuid(agyChosen.conversationId);
  if (!workingSet.has(agyUuid)) return null;
  const title =
    sanitizeSessionCandidate(agyChosen.title, { forbiddenNames, allowClientName: true }) ||
    sanitizeSessionCandidate(agyChosen.project, { forbiddenNames }) ||
    shortSessionUuid(agyChosen.conversationId);
  const showModel = Array.isArray(raw?.agyProbe?.show?.ran_models) && raw.agyProbe.show.ran_models.length
    ? raw.agyProbe.show.ran_models.at(-1)?.model
    : null;
  const modelName =
    sanitizeSessionCandidate(agyChosen.ran_model, { forbiddenNames, allowClientName: true }) ||
    sanitizeSessionCandidate(showModel, { forbiddenNames, allowClientName: true }) ||
    "";
  const lastActivity = raw?.agyProbe?.transcriptMeta?.at ?? agyChosen.ts ?? null;
  return {
    sessionId: agyChosen.conversationId,
    shortId: shortSessionUuid(agyChosen.conversationId),
    client: "antigravity",
    clientShort: shortClientLabel("antigravity"),
    title,
    modelsUsed: modelName ? [modelName] : [],
    lastActivity,
    clockLabel: lastActivity ? toClockStr(lastActivity, timeZone) : t("common.now"),
    dateYmd: lastActivity ? toLocalDateStr(lastActivity, timeZone) : "",
    totalCost: null,
    costStatus: "unpriced",
    isPartial: true,
    isActiveWithoutUsage: true,
    unpricedModels: [],
    totalTokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: null,
    isWorking: true,
  };
}

function buildContextCardModel(raw, now, timeZone, forbiddenNames = getForbiddenNames()) {
  const usageEntries = Array.isArray(raw?.usageReport) ? raw.usageReport : [];
  const recent = usageEntries
    .filter((e) => e?.measuredAt && Number.isFinite(e?.context?.inputTokens))
    .sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt))[0];

  if (!recent) {
    return {
      available: false,
      label: t("consumo.context.noActiveSession"),
      clientTag: "",
      inputTokens: null,
      ceilingTokens: DEFAULT_AUTOCOMPACT_TOKENS,
      usedPercent: null,
      isAutocompactCeiling: true,
      at: null,
      source: t("consumo.context.sampleNotRun"),
      timeLabel: t("common.noReading"),
    };
  }

  const inputTokens = recent.context.inputTokens;
  const realWindow = Number.isFinite(recent.context.windowTokens) && recent.context.windowTokens > 0
    ? recent.context.windowTokens
    : null;
  const ceilingTokens = realWindow ?? DEFAULT_AUTOCOMPACT_TOKENS;
  const usedPercent = Math.min(100, Math.round((inputTokens / ceilingTokens) * 100));

  const client = normalizeClientKey(recent.client);
  const recentUuid = extractSessionUuid(recent.session);
  let label =
    sanitizeSessionCandidate(raw?.status?.project, { forbiddenNames }) ||
    recent.currentModel ||
    shortClientLabel(client);
  if (client === "claude" && raw?.claudeProbe?.sessions?.length) {
    const activeCla =
      (recentUuid ? raw.claudeProbe.sessions.find((s) => extractSessionUuid(s.id) === recentUuid) : null) ??
      raw.claudeProbe.sessions.find((s) => s.state === "working") ??
      raw.claudeProbe.sessions[0];
    const clean =
      sanitizeSessionCandidate(activeCla?.title, { forbiddenNames, allowClientName: true }) ||
      sanitizeSessionCandidate(activeCla?.project, { forbiddenNames });
    if (clean) label = clean;
  } else if (client === "codex" && raw?.codexProbe?.sessions?.length) {
    const activeCod =
      (recentUuid ? raw.codexProbe.sessions.find((s) => extractSessionUuid(s.id) === recentUuid) : null) ??
      raw.codexProbe.sessions.find((s) => s.state === "working") ??
      raw.codexProbe.sessions[0];
    const clean =
      sanitizeSessionCandidate(activeCod?.title, { forbiddenNames, allowClientName: true }) ||
      sanitizeSessionCandidate(activeCod?.project, { forbiddenNames });
    if (clean) label = clean;
  } else if (client === "antigravity") {
    const ledger = Array.isArray(raw?.agyProbe?.ledger) ? raw.agyProbe.ledger : [];
    const activeAgy =
      (recentUuid
        ? ledger.find((e) => !e?.deleted && !e?.reconciled && extractSessionUuid(e?.conversationId) === recentUuid)
        : null) ??
      pickActiveAgyEntry(raw);
    const clean =
      sanitizeSessionCandidate(activeAgy?.title, { forbiddenNames, allowClientName: true }) ||
      sanitizeSessionCandidate(activeAgy?.project, { forbiddenNames });
    if (clean) label = clean;
  }

  return {
    available: true,
    label,
    clientTag: shortClientLabel(client),
    inputTokens,
    ceilingTokens,
    usedPercent,
    isAutocompactCeiling: realWindow === null,
    at: recent.measuredAt ?? null,
    source: `usage report (${recent.source ?? recent.client})`,
    timeLabel: toClockStr(recent.measuredAt, timeZone),
  };
}

function pickQuotaSlot(quotaObj, keys) {
  if (!quotaObj || typeof quotaObj !== "object") return null;
  for (const k of keys) {
    const entry = quotaObj[k];
    if (entry && Number.isFinite(entry.usedPercent)) {
      return {
        usedPercent: Math.min(100, Math.max(0, Math.round(entry.usedPercent))),
        resetsAt: entry.resetsAt ?? null,
      };
    }
  }
  return null;
}

function formatResetShort(resetsAt, now, timeZone) {
  if (!Number.isFinite(resetsAt)) return "";
  const date = new Date(resetsAt * 1000);
  const sameDay = date.getTime() - now < 20 * 3600 * 1000;
  const hhmm = formatTime(date.getTime(), timeZone);
  if (sameDay) return t("common.renews", { when: hhmm });
  const wk = formatWeekdayShort(date.getTime(), timeZone);
  return t("common.renews", { when: `${wk} ${hhmm}` });
}

function buildQuotasCompactModel(raw, now, timeZone) {
  const claudeRaw = raw?.quotas?.claude;
  const codexRaw = raw?.codexProbe?.quota ?? raw?.quotas?.codex;
  const agyGroups = parseAgyAllQuotaGroups(raw?.agyQuota, now);
  const agyGemFallback = raw?.quotas?.antigravity;

  const mkSlot = (slot, labelPrefix, clientKey, windowKey) => {
    if (!slot) return { usedPercent: null, isHot: false, isCritical: false, title: `${labelPrefix}: ${t("common.noReading")}` };
    const reset = formatResetShort(slot.resetsAt, now, timeZone);
    const isCritical = slot.usedPercent > getQuotaAlertPercent();
    return {
      usedPercent: slot.usedPercent,
      isHot: isCritical,
      isCritical,
      resetLabel: reset,
      title: `${labelPrefix} ${slot.usedPercent}%${reset ? ` (${reset})` : ""}`,
      client: clientKey,
      window: windowKey,
    };
  };

  const claudeH5 = mkSlot(pickQuotaSlot(claudeRaw, ["five_hour", "primary"]), t("consumo.quota.claudeFiveHour"), "claude", "5h");
  const claudeSem = mkSlot(pickQuotaSlot(claudeRaw, ["seven_day", "secondary"]), t("consumo.quota.claudeWeek"), "claude", "semana");

  const agyGemSlot = agyGroups?.gemini
    ? agyGroups.gemini.weekly ?? agyGroups.gemini.h5
    : pickQuotaSlot(agyGemFallback, ["gemini_weekly", "gemini_5h"]);
  const agy3pSlot = agyGroups?.thirdParty
    ? agyGroups.thirdParty.weekly ?? agyGroups.thirdParty.h5
    : null;

  const agyGem = mkSlot(agyGemSlot, t("consumo.quota.antigravityGemini"), "antigravity", "gemini");
  const agy3p = mkSlot(agy3pSlot, t("consumo.quota.antigravityThirdParty"), "antigravity", "claude_gpt");

  const codexH5 = mkSlot(pickQuotaSlot(codexRaw, ["five_hour", "primary"]), t("consumo.quota.codexFiveHour"), "codex", "5h");
  const codexSem = mkSlot(pickQuotaSlot(codexRaw, ["seven_day", "secondary"]), t("consumo.quota.codexWeek"), "codex", "semana");

  const hotAlerts = [claudeH5, claudeSem, agyGem, agy3p, codexH5, codexSem]
    .filter((s) => s.isCritical)
    .map((s) => ({
      client: s.client,
      window: s.window,
      usedPercent: s.usedPercent,
      resetLabel: s.resetLabel || "",
      label: s.title,
    }));

  return {
    claude: { h5: claudeH5, sem: claudeSem },
    antigravity: { gem: agyGem, thirdParty: agy3p },
    codex: { h5: codexH5, sem: codexSem },
    hotAlerts,
    hasHot: hotAlerts.length > 0,
  };
}

function buildFallbackUsageReportSessions(raw, timeZone) {
  const usageEntries = Array.isArray(raw?.usageReport) ? raw.usageReport : [];
  const bySession = new Map();
  for (const e of usageEntries) {
    if (!e?.session) continue;
    const prev = bySession.get(e.session);
    if (!prev || Date.parse(e.measuredAt ?? 0) >= Date.parse(prev.measuredAt ?? 0)) {
      bySession.set(e.session, e);
    }
  }
  return [...bySession.values()].map((e) => ({
    sessionId: e.session,
    shortId: String(e.session).slice(0, 8),
    client: normalizeClientKey(e.client),
    clientShort: shortClientLabel(normalizeClientKey(e.client)),
    title: e.currentModel ? `${normalizeClientKey(e.client)} · ${e.currentModel}` : String(e.session).slice(0, 8),
    modelsUsed: e.currentModel ? [e.currentModel] : Object.keys(e.models ?? {}),
    lastActivity: e.measuredAt ?? null,
    clockLabel: e.measuredAt ? toClockStr(e.measuredAt, timeZone) : "—",
    dateYmd: e.measuredAt ? toLocalDateStr(e.measuredAt, timeZone) : "",
    totalCost: Number.isFinite(e.estimatedUsd) ? e.estimatedUsd : null,
    totalTokens: Number(e.totalTokens ?? 0),
    inputTokens: Number(e.inputTokens ?? 0),
    cacheReadTokens: Number(e.cacheReadTokens ?? 0),
    cacheCreationTokens: Number(e.cacheCreationTokens ?? 0),
    outputTokens: Number(e.outputTokens ?? 0),
    reasoningOutputTokens: Number.isFinite(e.reasoningOutputTokens) ? Number(e.reasoningOutputTokens) : null,
    isWorking: false,
  }));
}

export function buildGastosSection(raw, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const forbiddenNames = getForbiddenNames(options.homeDir ?? homedir(), options.env ?? process.env);
  const probe = raw?.gastosProbe ?? null;
  const headlight = raw?.headlightState ?? probe?.headlight ?? { available: false, configured: false };
  const context = buildContextCardModel(raw, now, timeZone, forbiddenNames);
  const quotas = buildQuotasCompactModel(raw, now, timeZone);

  const status = probe?.status ?? "loading";
  const report = probe?.report ?? null;

  let periods = null;
  const workingSet = buildLiveSessionStatesMap(raw, now);
  const activeAgyPlaceholder = buildActiveAgyPlaceholderSession(raw, now, timeZone, forbiddenNames, workingSet);

  const appendActiveAgyIfMissing = (sessions) => {
    if (!activeAgyPlaceholder) return sessions;
    const targetUuid = extractSessionUuid(activeAgyPlaceholder.sessionId);
    if (sessions.some((s) => extractSessionUuid(s.sessionId) === targetUuid)) {
      return sessions;
    }
    return [activeAgyPlaceholder, ...sessions];
  };

  if (report && report.periods && typeof report.periods === "object") {
    const { titles, projects } = buildTitleLookup(raw, probe, forbiddenNames);

    const enrichSessions = (rawSessions) => {
      const list = (rawSessions ?? []).map((s) => {
        const uuid = extractSessionUuid(s.sessionId);
        const client = normalizeClientKey(s.client);
        const cleanTitle = sanitizeSessionCandidate(s.title, { forbiddenNames, allowClientName: true });
        const cleanProj = sanitizeSessionCandidate(s.project, { forbiddenNames });
        const title =
          cleanTitle ||
          titles.get(uuid) ||
          cleanProj ||
          projects.get(uuid) ||
          shortSessionUuid(s.sessionId);
        const totalCost = Number.isFinite(s.totalCost) ? s.totalCost : null;
        const unpricedModels = Array.isArray(s.unpricedModels) ? s.unpricedModels : [];
        const costStatus =
          s.costStatus ?? (totalCost === null ? "unpriced" : unpricedModels.length ? "partial" : "complete");
        return {
          sessionId: s.sessionId,
          shortId: shortSessionUuid(s.sessionId),
          client,
          clientShort: shortClientLabel(client),
          title,
          modelsUsed: s.modelsUsed ?? [],
          lastActivity: s.lastActivity ?? null,
          clockLabel: s.lastActivity ? toClockStr(s.lastActivity, timeZone) : "—",
          dateYmd: s.lastActivity ? toLocalDateStr(s.lastActivity, timeZone) : "",
          totalCost,
          costStatus,
          isPartial: Boolean(s.isPartial || costStatus === "partial" || costStatus === "unpriced"),
          unpricedModels,
          totalTokens: Number(s.totalTokens ?? 0),
          inputTokens: Number(s.inputTokens ?? 0),
          cacheReadTokens: Number(s.cacheReadTokens ?? 0),
          cacheCreationTokens: Number(s.cacheCreationTokens ?? 0),
          outputTokens: Number(s.outputTokens ?? 0),
          reasoningOutputTokens: Number.isFinite(s.reasoningOutputTokens) ? Number(s.reasoningOutputTokens) : null,
          isWorking: workingSet.has(uuid),
        };
      });

      const withPlaceholder = appendActiveAgyIfMissing(list);
      return withPlaceholder.sort((a, b) => {
        if (Boolean(a.isActiveWithoutUsage) !== Boolean(b.isActiveWithoutUsage)) {
          return a.isActiveWithoutUsage ? -1 : 1;
        }
        const ca = Number.isFinite(a.totalCost) ? a.totalCost : -1;
        const cb = Number.isFinite(b.totalCost) ? b.totalCost : -1;
        return cb - ca || b.totalTokens - a.totalTokens;
      });
    };

    const normalizeOutPeriod = (src, fallbackLabel) => {
      const p = src ?? {};
      const sessions = enrichSessions(p.sessions);
      const totalCost = Number.isFinite(p.totalCost) ? p.totalCost : null;
      const unpricedModels = Array.isArray(p.unpricedModels) ? p.unpricedModels : [];
      const costStatus =
        p.costStatus ?? (totalCost === null ? "unpriced" : unpricedModels.length ? "partial" : "complete");
      return {
        label: p.label ?? fallbackLabel,
        events: Number(p.events ?? 0),
        totalCost,
        costStatus,
        isPartial: Boolean(p.isPartial || costStatus === "partial" || costStatus === "unpriced"),
        unpricedModels,
        totalTokens: Number(p.totalTokens ?? 0),
        inputTokens: Number(p.inputTokens ?? 0),
        cacheReadTokens: Number(p.cacheReadTokens ?? 0),
        cacheCreationTokens: Number(p.cacheCreationTokens ?? 0),
        outputTokens: Number(p.outputTokens ?? 0),
        reasoningOutputTokens: Number(p.reasoningOutputTokens ?? 0),
        cacheHitPercent: Number.isFinite(p.cacheHitPercent) ? p.cacheHitPercent : computeCacheHitPercent(p),
        byClient: p.byClient ?? { claude: 0, antigravity: 0, codex: 0 },
        byClientMeta: p.byClientMeta ?? null,
        sessionCount: sessions.length,
        sessions,
      };
    };

    periods = {
      today: normalizeOutPeriod(report.periods.today, t("consumo.period.today")),
      "7d": normalizeOutPeriod(report.periods["7d"], t("consumo.period.sevenDays")),
      month: normalizeOutPeriod(report.periods.month, t("consumo.period.month")),
    };
  } else {
    const fallbackSess = appendActiveAgyIfMissing(buildFallbackUsageReportSessions(raw, timeZone));
    periods = {
      today: { label: t("consumo.period.today"), totalCost: null, costStatus: "loading", isPartial: false, unpricedModels: [], totalTokens: null, cacheHitPercent: null, byClient: null, byClientMeta: null, sessionCount: fallbackSess.length, sessions: fallbackSess },
      "7d": { label: t("consumo.period.sevenDays"), totalCost: null, costStatus: "loading", isPartial: false, unpricedModels: [], totalTokens: null, cacheHitPercent: null, byClient: null, byClientMeta: null, sessionCount: fallbackSess.length, sessions: fallbackSess },
      month: { label: t("consumo.period.month"), totalCost: null, costStatus: "loading", isPartial: false, unpricedModels: [], totalTokens: null, cacheHitPercent: null, byClient: null, byClientMeta: null, sessionCount: fallbackSess.length, sessions: fallbackSess },
    };
  }

  const fetchedClock = probe?.fetchedAt ? toClockStr(probe.fetchedAt, timeZone) : "";
  const footerSource =
    status === "loading"
      ? t("consumo.reading")
      : status === "missing_pathos"
        ? t("consumo.reading.pathosMissing")
        : status === "error"
          ? t("consumo.reading.error")
        : probe?.footerLabel || "pathos usage";

  const hasHotContext = Number.isFinite(context?.usedPercent) && context.usedPercent > getQuotaAlertPercent();
  return {
    status,
    source: probe?.source ?? "loading",
    durationMs: Number.isFinite(probe?.durationMs) ? probe.durationMs : report?.durationMs ?? null,
    footerText: fetchedClock && status === "ok" ? `${footerSource} · ${fetchedClock}` : footerSource,
    periods,
    context,
    cerebras: headlight,
    quotas,
    hasHotQuota: Boolean(quotas.hasHot || hasHotContext),
  };
}

// ---------- CSS, HTML e JS da aba Consumo ----------

export function gastosTabCss() {
  return `
.gastos-wrap { display: flex; flex-direction: column; gap: 10px; }
.gastos-card {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  box-shadow: var(--pathos-plate-shadow);
}
.gastos-head-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.gastos-seg {
  display: inline-flex;
  background: var(--pathos-sub);
  border: 1px solid var(--pathos-line);
  border-radius: 3px;
  padding: 1px;
  gap: 1px;
}
.gastos-seg-btn {
  border: 0;
  background: transparent;
  color: var(--pathos-muted);
  font: 500 10px 'IBM Plex Mono', ui-monospace, monospace;
  padding: 2px 6px;
  border-radius: 2px;
  cursor: pointer;
}
.gastos-seg-btn[aria-pressed="true"] {
  background: var(--pathos-plate);
  color: var(--pathos-ink);
  font-weight: 600;
}
.gastos-hero-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.gastos-hero-val-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.gastos-total-usd {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--pathos-ink-strong);
  line-height: 1.1;
}
.gastos-partial-tag {
  font-size: 9px;
  font-weight: 500;
  color: var(--pathos-muted);
  border: 1px solid var(--pathos-line);
  border-radius: 2px;
  padding: 0 4px;
  line-height: 1.4;
  white-space: nowrap;
}
.gastos-client-partial {
  font-size: 9px;
  color: var(--pathos-muted);
  margin-left: 2px;
}
.gastos-hero-meta {
  font-size: 10.5px;
  color: var(--pathos-muted);
  white-space: nowrap;
}
.gastos-clients-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  align-items: center;
  font-size: 10.5px;
  color: var(--pathos-muted);
}
.gastos-client-pill {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 3px;
  padding: 1px 4px;
  margin: 0 -4px;
  font: inherit;
  color: var(--pathos-ink);
  cursor: pointer;
}
.gastos-client-pill:hover { border-color: var(--pathos-line-strong); }
.gastos-client-pill[aria-pressed="true"] {
  background: var(--pathos-sub);
  border-color: var(--pathos-ink);
  font-weight: 600;
}
.gastos-mini-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}
.gastos-mini-card {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.gastos-mini-title {
  font-size: 9.5px;
  letter-spacing: 0.04em;
  color: var(--pathos-muted);
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gastos-mini-sub {
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gastos-mini-big {
  font-size: 15px;
  font-weight: 600;
  color: var(--pathos-ink-strong);
  line-height: 1.15;
}
.gastos-mini-meta {
  font-size: 10px;
  color: var(--pathos-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gastos-bar-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.gastos-track {
  flex: 1;
  height: 5px;
  background: var(--pathos-line);
  border-radius: 1px;
  overflow: hidden;
  min-width: 20px;
}
.gastos-fill {
  height: 100%;
  background: var(--pathos-ink);
  border-radius: 1px;
}
.gastos-fill.is-hot {
  background: var(--pathos-signal, var(--pathos-ink));
}
.gastos-hot-val {
  color: var(--pathos-signal-text, var(--pathos-ink));
  font-weight: 600;
}
.gastos-hatch {
  flex: 1;
  height: 5px;
  border-radius: 1px;
  background: repeating-linear-gradient(-45deg, var(--pathos-sub) 0 4px, var(--pathos-hatch) 4px 5.5px);
}
.gastos-quotas-box {
  background: var(--pathos-plate);
  border: 1px solid var(--pathos-line);
  border-radius: 4px;
  padding: 7px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.gastos-q-line {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
}
.gastos-q-name {
  font-weight: 600;
  color: var(--pathos-ink);
  white-space: nowrap;
}
.gastos-q-slot {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.gastos-q-lbl {
  color: var(--pathos-muted);
  white-space: nowrap;
  font-size: 10px;
}
.gastos-q-more {
  border-top: 1px solid var(--pathos-line);
  padding-top: 3px;
  margin-top: 1px;
}
.gastos-q-more-sum {
  list-style: none;
  cursor: pointer;
  font-size: 9.5px;
  color: var(--pathos-muted);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.gastos-q-more-sum::-webkit-details-marker { display: none; }
.gastos-q-more-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding-top: 4px;
}
.gastos-q-more-row {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-size: 10px;
  color: var(--pathos-muted);
}
.gastos-q-more-top {
  display: flex;
  justify-content: space-between;
  color: var(--pathos-ink);
}
.gastos-sess-list {
  display: flex;
  flex-direction: column;
}
.gastos-sess-item {
  border-top: 1px solid var(--pathos-line);
}
.gastos-sess-item:first-child { border-top: 0; }
.gastos-sess-summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  font-size: 11.5px;
  line-height: 1.3;
}
.gastos-sess-summary::-webkit-details-marker { display: none; }
.gastos-sess-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.gastos-sess-dot.is-working { background: var(--pathos-agent); }
.gastos-sess-dot.is-idle { border: 1.5px solid var(--pathos-idle); }
.gastos-sess-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.gastos-sess-tag { color: var(--pathos-muted); font-size: 9.5px; flex-shrink: 0; }
.gastos-sess-tok { color: var(--pathos-muted); font-size: 10.5px; white-space: nowrap; flex-shrink: 0; }
.gastos-sess-usd { font-weight: 500; font-size: 11px; white-space: nowrap; min-width: 60px; text-align: right; flex-shrink: 0; }
.gastos-sess-pending { color: var(--pathos-agent); font-size: 10px; white-space: nowrap; flex-shrink: 0; }
.gastos-sess-detail {
  padding: 4px 0 6px 12px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 10px;
  font-size: 10px;
  color: var(--pathos-muted);
}
.gastos-footer-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 9.5px;
  color: var(--pathos-muted);
  padding-top: 2px;
}
`;
}

function renderQuotaDetailListHtml(model) {
  const all = [
    ...(model?.quotas?.claude ?? []),
    ...(model?.quotas?.antigravity ?? []),
    ...(model?.quotas?.codex ?? []),
  ];
  if (!all.length) return "";
  const items = all
    .map((m) => {
      const pctStr = Number.isFinite(m.usedPercent) ? `${m.usedPercent}%` : t("common.noReading");
      const showObs = Boolean(m.observedClock) && !(m.source && m.source.includes(m.observedClock));
      const meta = [m.resetLabel, m.source || t("common.noReading"), showObs ? m.observedClock : ""].filter(Boolean).join(" · ");
      return `<div class="gastos-q-more-row">
        <div class="gastos-q-more-top"><span>${escHtml(m.label)}</span><span class="mono">${escHtml(pctStr)}</span></div>
        <span class="mono">${escHtml(meta)}</span>
      </div>`;
    })
    .join("");
  return `<details class="gastos-q-more" data-details-key="consumo-quotas-more">
    <summary class="gastos-q-more-sum mono"><span>${escHtml(t("consumo.quota.timesAndSources"))}</span><span><span class="summary-label-closed">${escHtml(t("consumo.seeDetails"))}</span><span class="summary-label-open">${escHtml(t("consumo.hideDetails"))}</span></span></summary>
    <div class="gastos-q-more-list">${items}</div>
  </details>`;
}

function renderQuotaSlotHtml(shortLabel, slot) {
  if (!slot || !Number.isFinite(slot.usedPercent)) {
    return `<span class="gastos-q-slot" title="${escHtml(slot?.title ?? t("consumo.quota.noReadingTitle", { label: shortLabel }))}">
      <span class="gastos-q-lbl mono">${escHtml(shortLabel)}</span>
      <span class="gastos-hatch" aria-hidden="true"></span>
      <span class="mono gastos-q-lbl">—</span>
    </span>`;
  }
  const pct = slot.usedPercent;
  const hot = Boolean(slot.isHot);
  return `<span class="gastos-q-slot" title="${escHtml(slot.title)}">
    <span class="gastos-q-lbl mono">${escHtml(shortLabel)}</span>
    <span class="gastos-track" role="meter" aria-label="${escHtml(slot.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
      <span class="gastos-fill${hot ? " is-hot" : ""}" style="width:${pct}%;display:block"></span>
    </span>
    <span class="mono ${hot ? "gastos-hot-val" : "gastos-q-lbl"}">${pct}%${hot ? "!" : ""}</span>
  </span>`;
}

function renderPeriodSessionsHtml(periodKey, periodData) {
  const sessions = periodData?.sessions ?? [];
  if (!sessions.length) {
    return `<span class="row-detail">${escHtml(t("consumo.session.noneInPeriod"))}</span>`;
  }
  return sessions
    .map((s, idx) => {
      const hiddenAttr = idx >= 3 ? ` data-gastos-extra="true" hidden` : "";
      const isPendingUsage = Boolean(s.isActiveWithoutUsage);
      const isUnpriced = s.costStatus === "unpriced" || !Number.isFinite(s.totalCost);
      const isPartial = !isUnpriced && s.costStatus === "partial";
      const usdText = isUnpriced ? t("common.noRate") : formatUsd(s.totalCost);
      const partialTitle = s.unpricedModels?.length
        ? t("consumo.session.partialNoRate", { models: s.unpricedModels.join(", ") })
        : t("consumo.session.partialModelNoRate");
      const reasonText = Number.isFinite(s.reasoningOutputTokens) ? formatIntPt(s.reasoningOutputTokens) : "—";
      const modelsText = (s.modelsUsed ?? []).join(", ") || "—";
      const sessUuid = extractSessionUuid(s.sessionId);
      const sessDomToken = String(s.shortId || idx).replace(/[^a-zA-Z0-9_-]/g, "_");
      const sessDomId = `gastos-sess-${periodKey}-${sessDomToken}-${idx}`;
      const detailsKey = `sess:${periodKey}:${s.sessionId || idx}`;
      const rightSummaryHtml = isPendingUsage
        ? `<span class="gastos-sess-pending mono">${escHtml(t("consumo.session.activeNoSpend"))}</span>`
        : `<span class="gastos-sess-tok mono">${escHtml(formatTokensCompact(s.totalTokens))}</span>
          <span class="gastos-sess-usd mono"${isPartial ? ` title="${escHtml(partialTitle)}"` : ""}>${escHtml(usdText)}${isPartial ? `<span class="gastos-client-partial"> ${escHtml(t("consumo.partial"))}</span>` : ""}</span>`;
      const detailBodyHtml = isPendingUsage
        ? `<span style="grid-column:1/-1">${escHtml(t("consumo.session.activeNoSpend"))}</span>
          <span>${escHtml(t("consumo.session.activity"))}: ${escHtml(s.clockLabel)}</span>
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(modelsText)}">${escHtml(t("consumo.session.model"))}: ${escHtml(modelsText)}</span>`
        : `<span>${escHtml(t("consumo.session.input"))}: ${escHtml(formatIntPt(s.inputTokens))}</span>
          <span>${escHtml(t("consumo.session.output"))}: ${escHtml(formatIntPt(s.outputTokens))}</span>
          <span>${escHtml(t("consumo.session.cacheRead"))}: ${escHtml(formatIntPt(s.cacheReadTokens))}</span>
          <span>${escHtml(t("consumo.session.cacheWritten"))}: ${escHtml(formatIntPt(s.cacheCreationTokens))}</span>
          <span>${escHtml(t("consumo.session.reasoning"))}: ${escHtml(reasonText)}</span>
          <span>${escHtml(t("consumo.session.activity"))}: ${escHtml(s.clockLabel)}</span>
          <span style="grid-column:1/-1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(modelsText)}">${escHtml(t("consumo.session.model"))}: ${escHtml(modelsText)}</span>`;
      return `<details class="gastos-sess-item" id="${escHtml(sessDomId)}" data-details-key="${escHtml(detailsKey)}" data-gastos-session-id="${escHtml(s.sessionId ?? "")}" data-gastos-session-uuid="${escHtml(sessUuid)}" data-gastos-period="${escHtml(periodKey)}" data-gastos-client="${escHtml(s.client)}"${hiddenAttr}>
        <summary class="gastos-sess-summary">
          <span class="gastos-sess-dot ${s.isWorking ? "is-working" : "is-idle"}" aria-hidden="true"></span>
          <span class="gastos-sess-name" title="${escHtml(s.title)}">${escHtml(s.title)}</span>
          <span class="gastos-sess-tag mono">${escHtml(s.clientShort)}</span>
          ${rightSummaryHtml}
        </summary>
        <div class="gastos-sess-detail mono">
          ${detailBodyHtml}
        </div>
      </details>`;
    })
    .join("");
}

export function renderGastosTab(model) {
  const g = model?.gastos ?? buildGastosSection(model ?? {}, {});
  const periods = g.periods ?? {};

  const renderClientPill = (clientKey, label, p) => {
    const meta = p?.byClientMeta?.[clientKey] ?? null;
    const rawVal = p?.byClient ? p.byClient[clientKey] : null;
    const costStatus = meta?.costStatus ?? (rawVal === null ? "unpriced" : "complete");
    const unpriced = meta?.unpricedModels ?? [];
    let valHtml = "—";
    let titleAttr = "";
    if (p?.byClient) {
      if (costStatus === "unpriced" || rawVal === null) {
        valHtml = t("common.noRate");
        if (unpriced.length) titleAttr = ` title="${escHtml(t("consumo.noRateFor", { models: unpriced.join(", ") }))}"`;
      } else if (costStatus === "partial") {
        valHtml = `${escHtml(formatUsdCompact(rawVal))}<span class="gastos-client-partial"> ${escHtml(t("consumo.partial"))}</span>`;
        if (unpriced.length) titleAttr = ` title="${escHtml(t("consumo.partialNoRate", { models: unpriced.join(", ") }))}"`;
      } else {
        valHtml = escHtml(formatUsdCompact(rawVal));
      }
    }
    return `<button type="button" class="gastos-client-pill" data-gastos-filter="${escHtml(clientKey)}" aria-pressed="false"${titleAttr}>${escHtml(label)} ${valHtml}</button>`;
  };

  const renderHeroForPeriod = (key, p, isDefault) => {
    const isPeriodUnpriced = p?.costStatus === "unpriced";
    const isPeriodPartial = p?.costStatus === "partial" && Number.isFinite(p?.totalCost);
    const usd =
      g.status === "loading"
        ? t("consumo.reading")
        : g.status === "missing_pathos"
          ? t("consumo.reading.pathosMissing")
          : g.status === "error"
            ? t("common.noReading")
            : isPeriodUnpriced
              ? t("common.noRate")
              : Number.isFinite(p?.totalCost)
                ? formatUsd(p.totalCost)
                : t("common.noRate");
    const unpricedTitle = p?.unpricedModels?.length
      ? t("consumo.noRateFor", { models: p.unpricedModels.join(", ") })
      : t("consumo.includesUnpricedModels");
    const partialBadge =
      g.status === "ok" && isPeriodPartial
        ? `<span class="gastos-partial-tag mono" title="${escHtml(unpricedTitle)}">${escHtml(t("consumo.partial"))}</span>`
        : "";
    const tokStr = Number.isFinite(p?.totalTokens) ? t("consumo.tokenCount", { count: formatTokensCompact(p.totalTokens) }) : "—";
    const cacheStr = Number.isFinite(p?.cacheHitPercent) ? t("consumo.cachePercent", { percent: p.cacheHitPercent }) : "";
    const metaRight = [tokStr, cacheStr].filter(Boolean).join(" · ");
    return `<div data-gastos-period-pane="${escHtml(key)}"${isDefault ? "" : " hidden"}>
      <div class="gastos-hero-row">
        <span class="gastos-hero-val-wrap"><span class="mono gastos-total-usd"${g.status === "ok" && isPeriodUnpriced ? ` title="${escHtml(unpricedTitle)}"` : ""}>${escHtml(usd)}</span>${partialBadge}</span>
        <span class="mono gastos-hero-meta">${escHtml(metaRight)}</span>
      </div>
      <div class="gastos-clients-row mono" style="margin-top:4px">
        ${renderClientPill("claude", "Claude", p)}
        <span>·</span>
        ${renderClientPill("antigravity", "AGY", p)}
        <span>·</span>
        ${renderClientPill("codex", "Codex", p)}
      </div>
    </div>`;
  };

  const ctx = g.context ?? {};
  const ctxPct = Number.isFinite(ctx.usedPercent) ? ctx.usedPercent : null;
  const ctxCountStr = ctx.available
    ? `${formatTokensCompact(ctx.inputTokens)}/${formatTokensCompact(ctx.ceilingTokens)}`
    : t("common.noReading");
  const ctxTitle = ctx.isAutocompactCeiling ? t("consumo.context.autocompactCeiling") : t("consumo.context.modelWindow");
  const ctxMetaHtml = ctx.available
    ? `<span class="mono gastos-mini-meta">${escHtml(ctxTitle)}</span>`
    : "";
  const ctxBarHtml = ctxPct !== null
    ? `<div class="gastos-bar-row" title="${escHtml(ctxTitle)}">
        <div class="gastos-track" role="meter" aria-label="${escHtml(t("consumo.context.active"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${ctxPct}">
          <div class="gastos-fill${ctxPct >= 90 ? " is-hot" : ""}" style="width:${ctxPct}%"></div>
        </div>
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${escHtml(ctxCountStr)}</span>
      </div>`
    : `<div class="gastos-bar-row">
        <div class="gastos-hatch" aria-hidden="true"></div>
        <span class="mono" style="font-size:10px;color:var(--pathos-muted)">${escHtml(ctxCountStr)}</span>
      </div>`;

  const cer = g.cerebras ?? {};
  const cerMain = cer.configured && Number.isFinite(cer.remainingUSD)
    ? formatUsdPt(cer.remainingUSD)
    : cer.available
      ? t("consumo.cerebras.noBudget")
      : t("common.noReading");
  const cerSub = cer.available
    ? `${Number.isFinite(cer.spentSinceUSD) ? `−${formatUsdCompactPt(cer.spentSinceUSD)}` : "—"} · ${t("consumo.cerebras.callCount", { n: Number.isFinite(cer.calls) ? cer.calls : 0 })}`
    : t("consumo.cerebras.unavailable");

  const q = g.quotas ?? {};

  const renderSessionsForPeriod = (key, p, isDefault) => {
    const count = p?.sessionCount ?? 0;
    const labelMap = { today: t("consumo.session.todayHeading"), "7d": t("consumo.session.sevenDayHeading"), month: t("consumo.session.monthHeading") };
    return `<div data-gastos-sessions-pane="${escHtml(key)}"${isDefault ? "" : " hidden"}>
      <div class="section-head" style="margin-bottom:3px">
        <h2 class="section-title">${escHtml(labelMap[key] || t("consumo.session.heading"))} (<span data-gastos-count="${escHtml(key)}">${count}</span>)</h2>
        ${count > 3 ? `<button type="button" class="link-btn mono" style="font-size:10px" data-gastos-more="${escHtml(key)}" aria-expanded="false">${escHtml(t("consumo.seeMore", { n: count }))}</button>` : ""}
      </div>
      <div class="gastos-sess-list">
        ${renderPeriodSessionsHtml(key, p)}
        <span class="row-detail" data-gastos-empty-filter="${escHtml(key)}" hidden>${escHtml(t("consumo.session.noneForClient"))}</span>
      </div>
    </div>`;
  };

  return `<div class="gastos-wrap" id="gastos-root">
    <section class="gastos-card" aria-label="${escHtml(t("consumo.section.estimatedSpend"))}">
      <div class="gastos-head-row">
        <h2 class="section-title">${escHtml(t("consumo.section.spend"))}</h2>
        <div class="gastos-seg" role="group" aria-label="${escHtml(t("consumo.period.label"))}">
          <button type="button" class="gastos-seg-btn" data-gastos-tab="today" aria-pressed="true">${escHtml(t("consumo.period.today"))}</button>
          <button type="button" class="gastos-seg-btn" data-gastos-tab="7d" aria-pressed="false">7d</button>
          <button type="button" class="gastos-seg-btn" data-gastos-tab="month" aria-pressed="false">${escHtml(t("consumo.period.monthShort"))}</button>
        </div>
      </div>
      ${renderHeroForPeriod("today", periods.today, true)}
      ${renderHeroForPeriod("7d", periods["7d"], false)}
      ${renderHeroForPeriod("month", periods.month, false)}
    </section>

    <div class="gastos-mini-grid">
      <section class="gastos-mini-card" id="gastos-context-card" aria-label="${escHtml(t("consumo.context.active"))}">
        <div class="gastos-head-row" style="gap:4px">
          <span class="mono gastos-mini-title">${escHtml(t("consumo.context.active"))}</span>
          ${ctx.clientTag ? `<span class="mono" style="font-size:9.5px;color:var(--pathos-muted)">${escHtml(ctx.clientTag)}</span>` : ""}
        </div>
        <span class="gastos-mini-sub" title="${escHtml(ctx.label || "")}">${escHtml(ctx.label || t("common.noReading"))}</span>
        ${ctxBarHtml}
        ${ctxMetaHtml}
      </section>
      <section class="gastos-mini-card" id="gastos-cerebras-card" aria-label="${escHtml(t("consumo.cerebras.balance"))}">
        <span class="mono gastos-mini-title">${escHtml(t("consumo.cerebras.balance"))}</span>
        <span class="mono gastos-mini-big">${escHtml(cerMain)}</span>
        <span class="mono gastos-mini-meta">${escHtml(cerSub)}</span>
      </section>
    </div>

    <section class="gastos-quotas-box" id="gastos-quotas-box" aria-label="${escHtml(t("consumo.quota.section"))}">
      <h2 class="section-title">${escHtml(t("consumo.quota.section"))}</h2>
      <div class="gastos-q-line">
        <span class="gastos-q-name">Claude</span>
        ${renderQuotaSlotHtml("5h", q.claude?.h5)}
        ${renderQuotaSlotHtml(t("consumo.quota.short.week"), q.claude?.sem)}
      </div>
      <div class="gastos-q-line">
        <span class="gastos-q-name">AGY</span>
        ${renderQuotaSlotHtml("Gem", q.antigravity?.gem)}
        ${renderQuotaSlotHtml("Cla/GPT", q.antigravity?.thirdParty)}
      </div>
      <div class="gastos-q-line">
        <span class="gastos-q-name">Codex</span>
        ${renderQuotaSlotHtml("5h", q.codex?.h5)}
        ${renderQuotaSlotHtml(t("consumo.quota.short.week"), q.codex?.sem)}
      </div>
      ${renderQuotaDetailListHtml(model)}
    </section>

    <section class="section" style="gap:4px" aria-label="${escHtml(t("consumo.session.byCost"))}">
      ${renderSessionsForPeriod("today", periods.today, true)}
      ${renderSessionsForPeriod("7d", periods["7d"], false)}
      ${renderSessionsForPeriod("month", periods.month, false)}
    </section>

    <div class="gastos-footer-row mono">
      <span>${escHtml(t("consumo.footer.source"))}: ${escHtml(g.footerText)}</span>
      <span>${escHtml(t("consumo.footer.estimatedApiPrice"))}</span>
    </div>
  </div>`;
}

export function gastosTabClientScript() {
  const clientText = JSON.stringify({
    seeMore: t("consumo.seeMore"),
    seeLess: t("consumo.seeLess"),
  });
  return `
  var gastosText = ${clientText};
  var gastosState = { period: "today", client: "all", showAll: {} };
  function syncGastosView() {
    var root = document.getElementById("gastos-root");
    if (!root) return;
    var tabBtns = root.querySelectorAll("[data-gastos-tab]");
    for (var i = 0; i < tabBtns.length; i++) {
      var k = tabBtns[i].getAttribute("data-gastos-tab");
      tabBtns[i].setAttribute("aria-pressed", k === gastosState.period ? "true" : "false");
    }
    var heroPanes = root.querySelectorAll("[data-gastos-period-pane]");
    for (var j = 0; j < heroPanes.length; j++) {
      heroPanes[j].hidden = heroPanes[j].getAttribute("data-gastos-period-pane") !== gastosState.period;
    }
    var sessPanes = root.querySelectorAll("[data-gastos-sessions-pane]");
    for (var m = 0; m < sessPanes.length; m++) {
      var pk = sessPanes[m].getAttribute("data-gastos-sessions-pane");
      sessPanes[m].hidden = pk !== gastosState.period;
      if (pk !== gastosState.period) continue;
      var items = sessPanes[m].querySelectorAll(".gastos-sess-item");
      var shown = 0;
      var matched = 0;
      var expanded = Boolean(gastosState.showAll[pk]);
      for (var n = 0; n < items.length; n++) {
        var c = items[n].getAttribute("data-gastos-client");
        var ok = gastosState.client === "all" || c === gastosState.client;
        if (ok) {
          matched++;
          items[n].hidden = !expanded && shown >= 3;
          shown++;
        } else {
          items[n].hidden = true;
        }
      }
      var cntEl = sessPanes[m].querySelector('[data-gastos-count="' + pk + '"]');
      if (cntEl) cntEl.textContent = String(matched);
      var emptyFilterEl = sessPanes[m].querySelector('[data-gastos-empty-filter="' + pk + '"]');
      if (emptyFilterEl) emptyFilterEl.hidden = !(items.length > 0 && matched === 0);
      var moreBtn = sessPanes[m].querySelector('[data-gastos-more="' + pk + '"]');
      if (moreBtn) {
        moreBtn.hidden = matched <= 3;
        moreBtn.textContent = expanded ? gastosText.seeLess : gastosText.seeMore.replace("{n}", String(matched));
        moreBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
      }
    }
    var pills = root.querySelectorAll("[data-gastos-filter]");
    for (var p = 0; p < pills.length; p++) {
      var f = pills[p].getAttribute("data-gastos-filter");
      pills[p].setAttribute("aria-pressed", f === gastosState.client ? "true" : "false");
    }
  }
  function normSessToken(v) {
    return String(v || "").trim().toLowerCase();
  }
  function findGastosSessionElement(sessionId, client) {
    var root = document.getElementById("gastos-root");
    if (!root) return null;
    var target = normSessToken(sessionId);
    if (!target) return null;
    var periodsOrder = ["today", "7d", "month"];
    for (var pi = 0; pi < periodsOrder.length; pi++) {
      var pk = periodsOrder[pi];
      var pane = root.querySelector('[data-gastos-sessions-pane="' + pk + '"]');
      if (!pane) continue;
      var items = pane.querySelectorAll(".gastos-sess-item");
      for (var ii = 0; ii < items.length; ii++) {
        var el = items[ii];
        var sid = normSessToken(el.getAttribute("data-gastos-session-id"));
        var suuid = normSessToken(el.getAttribute("data-gastos-session-uuid"));
        if (sid === target || suuid === target || (target.length >= 8 && (sid.indexOf(target) >= 0 || suuid.indexOf(target) >= 0 || target.indexOf(suuid) >= 0 && suuid.length >= 8))) {
          if (!client || el.getAttribute("data-gastos-client") === client) {
            return { period: pk, el: el };
          }
        }
      }
    }
    return null;
  }
  window.__pathosJumpToConsumoSession = function (sessionId, client) {
    var match = findGastosSessionElement(sessionId, client);
    if (match) {
      gastosState.period = match.period;
      if (gastosState.client !== "all" && gastosState.client !== match.el.getAttribute("data-gastos-client")) {
        gastosState.client = "all";
      }
      gastosState.showAll[match.period] = true;
      syncGastosView();
      match.el.open = true;
      var dk = match.el.getAttribute("data-details-key");
      if (dk && window.__pathosRecordOpenDetail) window.__pathosRecordOpenDetail(dk, true);
      if (match.el.id && window.__pathosFocusTargetInPanel) {
        window.__pathosFocusTargetInPanel(match.el.id);
      }
      return true;
    }
    var root = document.getElementById("gastos-root");
    if (root && client && ["claude", "antigravity", "codex"].indexOf(client) >= 0) {
      var pane = root.querySelector('[data-gastos-sessions-pane="' + gastosState.period + '"]');
      var hasClient = pane && pane.querySelector('.gastos-sess-item[data-gastos-client="' + client + '"]');
      gastosState.client = hasClient ? client : "all";
    } else {
      gastosState.client = "all";
    }
    syncGastosView();
    if (window.__pathosFocusTargetInPanel) {
      window.__pathosFocusTargetInPanel("gastos-root");
    }
    return false;
  };
  document.addEventListener("click", function (ev) {
    var target = ev.target && ev.target.closest ? ev.target.closest("#gastos-root [data-gastos-tab], #gastos-root [data-gastos-filter], #gastos-root [data-gastos-more]") : null;
    if (!target) return;
    if (target.hasAttribute("data-gastos-tab")) {
      gastosState.period = target.getAttribute("data-gastos-tab") || "today";
      syncGastosView();
    } else if (target.hasAttribute("data-gastos-filter")) {
      var c = target.getAttribute("data-gastos-filter");
      gastosState.client = gastosState.client === c ? "all" : c;
      syncGastosView();
    } else if (target.hasAttribute("data-gastos-more")) {
      var pk = target.getAttribute("data-gastos-more");
      gastosState.showAll[pk] = !gastosState.showAll[pk];
      syncGastosView();
    }
  });
  window.__pathosGastosSync = syncGastosView;
  syncGastosView();
`;
}
