/**
 * PATHOS PANORAMA — Read-only live data model.
 *
 * Reads real PATHOS sources and local session tails without inventing metrics:
 * missing fields or stopped sources become unknown state or "sem leitura".
 */

import { execFile } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import { runAgy } from "./agy-bridge.mjs";
import { listInbox } from "./inbox.mjs";
import { promisesNotice, runMemory } from "./memory.mjs";
import { promiseAsksHuman } from "./promise-priority.mjs";
import { northText, projectNorth, userNorth } from "./memory-north.mjs";
import { headlightBudget, headlightCost, headlightErrorNotice } from "./memory-headlight.mjs";
import { readClaudeSessions } from "./panorama-claude.mjs";
import { readCodexSessions } from "./panorama-codex.mjs";
import { generateMandalaGeometry } from "./panorama-mandala.mjs";
import { loadQuota, quotaEntries, resetLabel, windowLabel } from "./usage-quota.mjs";

// TODO(integração A): idioma, ajustes, gastos e leitor rápido do agy vêm de módulos
// que a missão A porta do painel privado. Sem eles, o modelo segue com os substitutos
// abaixo: textos pelo próprio identificador da chave, limiar de cota fixo em 80%,
// sem seção de gastos e Antigravity pelo CLI (agy-bridge), como antes da fusão.
async function optionalModule(name) {
  try {
    return await import(name);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes(name.slice(2))) return null;
    throw error;
  }
}
const i18nModule = await optionalModule("./panorama-i18n.mjs");
const configModule = await optionalModule("./panorama-config.mjs");
const gastosModule = await optionalModule("./panorama-gastos.mjs");
const agyFastModule = await optionalModule("./panorama-agy.mjs");

const interpolateKey = (key, vars = {}) =>
  String(key).replace(/\{(\w+)\}/g, (whole, name) => (vars?.[name] ?? whole));
const t = i18nModule?.t ?? ((key, vars) => interpolateKey(key, vars));
const tLabel = i18nModule?.tLabel ??
  ((label) => (label && typeof label.key === "string" ? t(label.key, label.vars ?? {}) : ""));
const setLocale = i18nModule?.setLocale ?? (() => {});
const formatTime = i18nModule?.formatTime ?? ((ms, timeZone) =>
  new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }));
const formatDayMonth = i18nModule?.formatDayMonth ?? ((ms, timeZone) =>
  new Date(ms).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone }));
const getQuotaAlertPercent = configModule?.getQuotaAlertPercent ?? (() => 80);
const getGastosProbe = gastosModule?.getGastosProbe ?? (() => null);
const refreshGastosProbe = gastosModule?.refreshGastosProbe ?? (async () => null);
const readAgyFastState = agyFastModule?.readAgyFastState ?? null;
// TODO(integração A): leitor rápido do ledger do agy (agy.mjs no painel privado) ainda sem porto.
// A leitura leve dos agentes devolve o Antigravity como indisponível, com o motivo.
const agyFastUnavailable = () => ({
  status: null, ledger: null, chosen: null, show: null, transcriptMeta: null, showError: null,
  error: "leitor rápido do agy ausente",
});

const execFileAsync = promisify(execFile);

export const DEFAULT_PATHOS_BIN = fileURLToPath(new URL(".", import.meta.url));
export const DEFAULT_PATHOS_CLI = fileURLToPath(new URL("./pathos.mjs", import.meta.url));
export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
export const AUTOCOMPACT_TOKENS = 280000;
export const SINTONIA_MAX_BYTES = 1400;

const WORKING_WINDOW_MS = 5 * 60 * 1000;
const IDLE_WINDOW_MS = 60 * 60 * 1000;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const DAY_24H_MS = 24 * 60 * 60 * 1000;
const AGY_TIMEOUT_MS = 5000;
const AGY_QUOTA_TIMEOUT_MS = 8000;
const AGY_RECENT_STEP_MS = 2 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECRET_PATTERN =
  /(?:\b(?:csk|sk|xox[baprs]|gh[pousr])[-_][a-z0-9_-]{12,}|\b(?:github_pat_|AKIA|AIza)[a-z0-9_-]{15,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer|basic)\s+[a-z0-9._+/=-]{8,}|\b(?:password|passwd|senha|secret|token|cookie|(?:api[-_ ]?)?key|rcon)\s*["']?\s*[:=]\s*["']?\S+|https?:\/\/[^/\s]+:[^@\s]+@)/gi;

export function sanitizeText(value) {
  if (typeof value !== "string") return "";
  return value.replace(SECRET_PATTERN, "[redigido]").trim();
}

export function formatClock(isoOrMs, now = Date.now(), timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  const hhmm = formatTime(ms, timeZone);
  const nowDay = formatDayMonth(now, timeZone);
  const targetDay = formatDayMonth(ms, timeZone);
  if (nowDay === targetDay && Math.abs(now - ms) < 36 * 3600 * 1000) return hhmm;
  return t("common.dayClock", { day: targetDay, clock: hhmm });
}

/**
 * Idade relativa como rótulo { key, vars }: "há N s", "há N min" ou o relógio.
 * Quem precisa decidir pela forma compara a chave, nunca o texto exibido.
 */
export function relativeAgeLabel(isoOrMs, now = Date.now(), timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return { key: "common.now", vars: {} };
  const diffSec = Math.max(0, Math.round((now - ms) / 1000));
  if (diffSec < 60) return { key: "common.ago.seconds", vars: { n: diffSec } };
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return { key: "common.ago.minutes", vars: { n: diffMin } };
  return { key: "common.clock", vars: { clock: formatClock(ms, now, timeZone) } };
}

export function formatRelativeAge(isoOrMs, now = Date.now(), timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  const label = relativeAgeLabel(ms, now, timeZone);
  return label.key === "common.clock" ? label.vars.clock : tLabel(label);
}

function diffCalendarDays(fromMs, toMs, timeZone = DEFAULT_TIMEZONE) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  const toDayUtc = (ms) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(ms));
    const [y, m, d] = parts.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.max(0, Math.round((toDayUtc(toMs) - toDayUtc(fromMs)) / 86400000));
}

function readHeadJsonFields(filePath) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.alloc(16 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const lines = buf.subarray(0, n).toString("utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (obj?.type === "session_meta" && obj.payload) {
          return {
            at: obj.payload.timestamp || obj.timestamp || null,
            cwd: obj.payload.cwd || null,
          };
        }
        if (obj?.timestamp || obj?.cwd) {
          return {
            at: typeof obj.timestamp === "string" ? obj.timestamp : null,
            cwd: typeof obj.cwd === "string" ? obj.cwd : null,
          };
        }
      } catch {
        // Linha inicial parcial ou muito longa: tenta extrair timestamp/cwd por regex seguro
        const tsMatch = line.match(/"timestamp"\s*:\s*"([^"]+)"/);
        const cwdMatch = line.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)+)"/);
        if (tsMatch || cwdMatch) {
          let cwdVal = null;
          if (cwdMatch) {
            try { cwdVal = JSON.parse(`"${cwdMatch[1]}"`); } catch { cwdVal = cwdMatch[1]; }
          }
          return { at: tsMatch ? tsMatch[1] : null, cwd: cwdVal };
        }
        break;
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
  return null;
}

export function resolvePromiseSessionOrigins(
  promises,
  {
    codexSessionsRoot = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"),
    claudeProjectsRoot = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects"),
  } = {}
) {
  const needed = new Set();
  for (const p of Array.isArray(promises) ? promises : []) {
    const src = `${p?.detail ?? ""} ${p?.title ?? ""}`;
    const m = src.match(/headlight-([0-9a-f]{8})/i);
    if (m) needed.add(m[1].toLowerCase());
  }
  const found = {};
  if (!needed.size) return found;

  const scanCodex = (dir, depth = 0) => {
    if (depth > 4 || Object.keys(found).length >= needed.size) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (Object.keys(found).length >= needed.size) break;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        scanCodex(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".jsonl")) {
        const lower = e.name.toLowerCase();
        for (const id8 of needed) {
          if (found[id8] || !lower.includes(id8)) continue;
          const head = readHeadJsonFields(full);
          const dateFromName = e.name.match(/rollout-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/i);
          const fallbackAt = dateFromName
            ? `${dateFromName[1]}T${dateFromName[2]}:${dateFromName[3]}:${dateFromName[4]}`
            : null;
          found[id8] = {
            at: head?.at || fallbackAt,
            cwd: head?.cwd || null,
          };
        }
      }
    }
  };
  scanCodex(codexSessionsRoot);

  if (Object.keys(found).length < needed.size) {
    let projDirs = [];
    try { projDirs = readdirSync(claudeProjectsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch {}
    for (const d of projDirs) {
      if (Object.keys(found).length >= needed.size) break;
      const dirPath = join(claudeProjectsRoot, d.name);
      let files = [];
      try { files = readdirSync(dirPath, { withFileTypes: true }); } catch { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
        const lower = f.name.toLowerCase();
        for (const id8 of needed) {
          if (found[id8] || !lower.startsWith(id8)) continue;
          const head = readHeadJsonFields(join(dirPath, f.name));
          if (head) found[id8] = head;
        }
      }
    }
  }
  return found;
}

function extractPromiseVerb(title) {
  let clean = String(title ?? "").trim();
  clean = clean
    .replace(/^(?:Assistant|Agent)\s+(?:committed|commits|promised)\s+to\s+/i, "")
    .replace(/^Agent\s+is\s+waiting\s+for\s+the\s+user\s+to\s+/i, "")
    .replace(/^Compromisso\s+de\s+/i, "")
    .replace(/^Ação\s+pendente:\s*/i, "")
    .replace(/^User\s+requires\s+/i, "")
    .trim();
  if (!clean) return { verb: "", rest: "" };
  const firstSpace = clean.search(/\s/);
  const firstWord = firstSpace === -1 ? clean : clean.slice(0, firstSpace);
  const tail = firstSpace === -1 ? "" : clean.slice(firstSpace + 1);
  if (/^[a-zà-ú]+(?:ar|er|ir|or|ôr)$/i.test(firstWord)) {
    const verb = firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
    return { verb, rest: tail };
  }
  return { verb: "", rest: clean };
}

// Project of a promise: the explicit project, else the folder it came from, else the
// current project when the text names it. No owner-specific guesses in the public build.
function inferPromiseProject(p, { currentProject, originCwd }) {
  const rawProj = typeof p?.project === "string" ? p.project.trim() : "";
  if (rawProj && rawProj !== "_user" && rawProj !== "user") {
    return rawProj;
  }
  if (typeof originCwd === "string" && originCwd.trim()) {
    // The origin folder may come from another OS (a Windows path read on macOS or Linux),
    // so split on both separators instead of relying on the host's path rules.
    const base = basename(originCwd.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/")).replace(/-(fix-)?wt$/i, "").toLowerCase();
    if (base) {
      if (currentProject && canonicalProjectKey(base) === canonicalProjectKey(currentProject)) {
        return currentProject;
      }
      return base;
    }
  }
  const haystack = `${p?.id ?? ""} ${p?.title ?? ""} ${p?.quote ?? ""}`;
  if (currentProject && haystack.toLowerCase().includes(currentProject.toLowerCase())) {
    return currentProject;
  }
  return rawProj || currentProject || "user";
}

function formatPromiseGroupLabel(proj) {
  const key = String(proj).toLowerCase();
  if (key === "geral") return "Geral";
  if (key === "user" || key === "_user") return "Usuário";
  return proj;
}

export function formatShortDate(isoOrMs, timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  return formatDayMonth(ms, timeZone);
}

export async function loadPathosModules(binDir = DEFAULT_PATHOS_BIN) {
  if (resolve(binDir) === resolve(DEFAULT_PATHOS_BIN)) {
    return {
      runMemory,
      promisesNotice,
      listInbox,
      loadQuota,
      quotaEntries,
      windowLabel,
      resetLabel,
      headlightErrorNotice,
      runAgy,
      pathosCli: DEFAULT_PATHOS_CLI,
      headlightBudget,
      headlightCost,
    };
  }
  const [memoryMod, quotaMod, headlightMod, inboxMod] = await Promise.all([
    import(pathToFileURL(join(binDir, "memory.mjs")).href),
    import(pathToFileURL(join(binDir, "usage-quota.mjs")).href),
    import(pathToFileURL(join(binDir, "memory-headlight.mjs")).href),
    import(pathToFileURL(join(binDir, "inbox.mjs")).href).catch(() => null),
  ]);
  return {
    runMemory: memoryMod.runMemory,
    promisesNotice: memoryMod.promisesNotice,
    listInbox: inboxMod?.listInbox ?? null,
    loadQuota: quotaMod.loadQuota,
    quotaEntries: quotaMod.quotaEntries,
    windowLabel: quotaMod.windowLabel,
    resetLabel: quotaMod.resetLabel,
    headlightErrorNotice: headlightMod.headlightErrorNotice,
    headlightBudget: headlightMod.headlightBudget,
    headlightCost: headlightMod.headlightCost,
    pathosCli: join(binDir, "pathos.mjs"),
  };
}

function parseAgyStatusText(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const daemonLine = raw.match(/daemon\s*:\s*(up|down)([^\n]*)/i);
  const convLine = raw.match(/conversations\s*:\s*([^\n]+)/i);
  return {
    daemonUp: daemonLine ? daemonLine[1].toLowerCase() === "up" : null,
    daemonInfo: daemonLine ? sanitizeText(daemonLine[2].replace(/[()]/g, "").trim()) : "",
    conversations: convLine ? sanitizeText(convLine[1].trim()) : "",
  };
}

function pickLatestLedgerEntry(entries) {
  if (!Array.isArray(entries)) return null;
  return entries.reduce((best, cur) => {
    if (!cur?.ts) return best;
    const flags = Array.isArray(cur.flags) ? cur.flags : [];
    if (cur.deleted || cur.reconciled || flags.includes("deleted") || flags.includes("reconciled")) {
      return best;
    }
    const curMs = Date.parse(cur.ts);
    if (!Number.isFinite(curMs)) return best;
    if (!best) return cur;
    return curMs >= Date.parse(best.ts) ? cur : best;
  }, null);
}

function readTranscriptTailMeta(transcriptPath) {
  if (typeof transcriptPath !== "string" || !transcriptPath.trim()) return null;
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
    const stat = fstatSync(fd);
    const maxBytes = 16 * 1024;
    const length = Math.min(stat.size, maxBytes);
    const offset = Math.max(0, stat.size - length);
    const buf = Buffer.alloc(length);
    if (length > 0) readSync(fd, buf, 0, length, offset);
    const lines = buf.toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let lastEntry = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        lastEntry = JSON.parse(lines[i]);
        break;
      } catch {
        // Partial or malformed leading line: try the previous one.
      }
    }
    return {
      at: typeof lastEntry?.created_at === "string" ? lastEntry.created_at : null,
      mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null,
      lastStep: lastEntry
        ? {
            step_index: lastEntry.step_index,
            type: lastEntry.type,
            status: lastEntry.status,
            hasToolCalls: Array.isArray(lastEntry.tool_calls) && lastEntry.tool_calls.length > 0,
          }
        : null,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function pickFinishedAt({ show, transcriptMeta, chosen }) {
  if (typeof show?.finishedAt === "string" && Number.isFinite(Date.parse(show.finishedAt))) {
    return show.finishedAt;
  }
  const tAtMs = typeof transcriptMeta?.at === "string" ? Date.parse(transcriptMeta.at) : NaN;
  const tMtimeMs = Number.isFinite(transcriptMeta?.mtimeMs) ? transcriptMeta.mtimeMs : NaN;
  if (Number.isFinite(tAtMs) && Number.isFinite(tMtimeMs)) {
    return tMtimeMs > tAtMs ? new Date(tMtimeMs).toISOString() : transcriptMeta.at;
  }
  if (Number.isFinite(tAtMs)) return transcriptMeta.at;
  if (Number.isFinite(tMtimeMs)) return new Date(tMtimeMs).toISOString();
  const artifactTimes = (Array.isArray(show?.artifacts) ? show.artifacts : [])
    .map((a) => a?.updated)
    .filter((u) => typeof u === "string" && Number.isFinite(Date.parse(u)))
    .sort((a, b) => Date.parse(b) - Date.parse(a));
  if (artifactTimes.length) return artifactTimes[0];
  if (typeof chosen?.ts === "string" && Number.isFinite(Date.parse(chosen.ts))) return chosen.ts;
  return null;
}

function pickLastStepAt({ show, transcriptMeta }) {
  if (typeof show?.finishedAt === "string" && Number.isFinite(Date.parse(show.finishedAt))) {
    return show.finishedAt;
  }
  const tAtMs = typeof transcriptMeta?.at === "string" ? Date.parse(transcriptMeta.at) : NaN;
  const tMtimeMs = Number.isFinite(transcriptMeta?.mtimeMs) ? transcriptMeta.mtimeMs : NaN;
  if (Number.isFinite(tAtMs) && Number.isFinite(tMtimeMs)) {
    return tMtimeMs > tAtMs ? new Date(tMtimeMs).toISOString() : transcriptMeta.at;
  }
  if (Number.isFinite(tAtMs)) return transcriptMeta.at;
  if (Number.isFinite(tMtimeMs)) return new Date(tMtimeMs).toISOString();
  return null;
}

function isTimeoutError(err) {
  return Boolean(err?.killed || err?.code === "ETIMEDOUT");
}

export async function probeAntigravity({
  pathosCli = DEFAULT_PATHOS_CLI,
  cwd,
  timeoutMs = AGY_TIMEOUT_MS,
  runAgyFn,
} = {}) {
  if (!pathosCli && !runAgyFn) {
    return { status: null, ledger: null, chosen: null, show: null, transcriptMeta: null, error: "cli-ausente" };
  }
  const useDirect = Boolean(runAgyFn) || resolve(pathosCli) === resolve(DEFAULT_PATHOS_CLI);
  const invoke = (sub, args) => {
    if (useDirect) {
      return (runAgyFn ?? runAgy)(sub, args, { cwd, timeoutMs });
    }
    return execFileAsync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", pathosCli, "agent", sub, ...args],
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    ).then((res) => ({ exitCode: 0, stdout: res.stdout, stderr: res.stderr, json: null }));
  };

  const [statusRes, ledgerRes] = await Promise.allSettled([
    invoke("status", []),
    invoke("ledger", ["--json"]),
  ]);

  const status =
    statusRes.status === "fulfilled" && statusRes.value?.exitCode === 0
      ? parseAgyStatusText(statusRes.value.stdout)
      : null;

  let ledger = null;
  if (ledgerRes.status === "fulfilled" && ledgerRes.value?.exitCode === 0) {
    try {
      const parsed = ledgerRes.value.json ?? JSON.parse(ledgerRes.value.stdout);
      if (Array.isArray(parsed?.entries)) ledger = parsed.entries;
    } catch {
      ledger = null;
    }
  }

  const chosen = pickLatestLedgerEntry(ledger);
  let show = null;
  let transcriptMeta = null;
  let showError = null;
  if (chosen?.conversationId && UUID_RE.test(String(chosen.conversationId))) {
    try {
      const showRes = await invoke("show", [chosen.conversationId, "--json"]);
      if (showRes.exitCode === 0) {
        show = showRes.json ?? JSON.parse(showRes.stdout);
        if (show?.transcript) {
          transcriptMeta = readTranscriptTailMeta(show.transcript);
        }
      } else {
        show = null;
        showError = "indisponível";
      }
    } catch (err) {
      show = null;
      showError = isTimeoutError(err) ? "timeout" : "indisponível";
    }
  }

  const error =
    status === null && ledger === null
      ? isTimeoutError(statusRes.reason) || isTimeoutError(ledgerRes.reason)
        ? "timeout"
        : "indisponível"
      : null;

  return { status, ledger, chosen, show, transcriptMeta, showError, error };
}

export function parseGeminiQuotaRaw(raw, observedAtMs = Date.now()) {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const root = parsed?.response && typeof parsed.response === "object" ? parsed.response : parsed;
  const groups = Array.isArray(root?.groups) ? root.groups : null;
  if (!groups || !groups.length) return null;

  const geminiGroup =
    groups.find((g) => /gemini/i.test(String(g?.displayName ?? ""))) ??
    groups.find((g) =>
      Array.isArray(g?.buckets) && g.buckets.some((b) => /^gemini/i.test(String(b?.bucketId ?? "")))
    );
  if (!geminiGroup || !Array.isArray(geminiGroup.buckets)) return null;

  const quota = {};
  const observedAt = Math.round(observedAtMs / 1000);
  for (const bucket of geminiGroup.buckets) {
    if (!bucket || typeof bucket !== "object") continue;
    const win = String(bucket.window ?? "").toLowerCase();
    const id = String(bucket.bucketId ?? "");
    const windowMinutes =
      win === "5h" || /5h/i.test(id)
        ? 300
        : win === "weekly" || /weekly/i.test(id)
          ? 10080
          : null;
    if (!windowMinutes) continue;

    // Protobuf JSON omits zero values: a missing remainingFraction in a present bucket means 0 remaining (100% used).
    const rawRemaining = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction : 0;
    const remaining = Math.min(1, Math.max(0, rawRemaining));
    const usedPercent = Math.min(100, Math.max(0, Math.round((1 - remaining) * 1000) / 10));
    const resetMs = typeof bucket.resetTime === "string" ? Date.parse(bucket.resetTime) : NaN;
    const resetsAt = Number.isFinite(resetMs) ? Math.round(resetMs / 1000) : undefined;
    const key = windowMinutes === 300 ? "gemini_5h" : "gemini_weekly";
    quota[key] = {
      usedPercent,
      windowMinutes,
      ...(resetsAt ? { resetsAt } : {}),
      observedAt,
    };
  }
  return Object.keys(quota).length ? quota : null;
}

export async function probeAntigravityQuota({
  pathosCli = DEFAULT_PATHOS_CLI,
  cwd,
  timeoutMs = AGY_QUOTA_TIMEOUT_MS,
  runAgyFn,
} = {}) {
  if (!pathosCli && !runAgyFn) return { raw: null, observedAtMs: null, error: "cli-ausente" };
  const useDirect = Boolean(runAgyFn) || resolve(pathosCli) === resolve(DEFAULT_PATHOS_CLI);
  try {
    const res = useDirect
      ? await (runAgyFn ?? runAgy)("quota", ["--raw"], { cwd, timeoutMs })
      : await execFileAsync(
          process.execPath,
          ["--disable-warning=ExperimentalWarning", pathosCli, "agent", "quota", "--raw"],
          { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
        ).then((r) => ({ exitCode: 0, stdout: r.stdout, json: null }));
    if (res.exitCode !== 0) {
      return { raw: null, observedAtMs: null, error: "indisponível" };
    }
    const parsed = res.json ?? JSON.parse(res.stdout);
    return { raw: parsed, observedAtMs: Date.now(), error: null };
  } catch (err) {
    return {
      raw: null,
      observedAtMs: null,
      error: isTimeoutError(err) ? "timeout" : "indisponível",
    };
  }
}

function parseSintoniaText(rawText) {
  if (typeof rawText !== "string" || !rawText.trim() || rawText.trim() === "No sintonia card yet.") {
    return null;
  }
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  let headerDate = "";
  let sourcePath = "";
  const bodyLines = [];
  for (const line of lines) {
    if (line.startsWith("## Sintonia")) {
      const m = line.match(/(\d{4}-\d{2}-\d{2})/);
      if (m) headerDate = m[1];
      continue;
    }
    if (line.startsWith("Fonte completa:")) {
      sourcePath = sanitizeText(line.slice("Fonte completa:".length).trim());
      continue;
    }
    bodyLines.push(line);
  }
  const body = bodyLines.join("\n").trim();
  return {
    date: headerDate,
    bytes: Buffer.byteLength(body, "utf8"),
    maxBytes: SINTONIA_MAX_BYTES,
    lines: body.split("\n").map((l) => sanitizeText(l)).filter(Boolean),
    sourcePath,
  };
}

function parseHeadlightError(rawNotice) {
  if (typeof rawNotice !== "string" || !rawNotice.trim()) return null;
  const text = sanitizeText(rawNotice);
  const atMatch = text.match(/falhou em ([^\s(]+)/);
  const cmdMatch = text.match(/Refaça com:\s*(.+)$/);
  return {
    id: "headlight-last-error",
    title: text.replace(/^⚠\s*/, "").replace(/\.\s*Refaça com:.*$/, ""),
    command: cmdMatch ? cmdMatch[1].trim() : "",
    at: atMatch ? atMatch[1] : null,
    source: "headlights/last-error.json",
  };
}

function formatModelName(rawModel, fallback) {
  if (!rawModel || typeof rawModel !== "string") return fallback;
  const claude = rawModel.match(/^claude-([a-z]+)-(\d+)-(\d+)/i);
  if (claude) {
    return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  }
  return rawModel;
}

function canonicalProjectKey(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/-(fix-)?wt$/i, "")
    .replace(/[^a-z0-9]+/g, "");
}

function isSameMissionProject(session, { project, missionRootCwd }) {
  if (!session) return false;
  const sessionCwd = typeof session.cwd === "string" ? session.cwd.trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase() : "";
  const rootCwd = typeof missionRootCwd === "string" ? missionRootCwd.trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase() : "";
  if (sessionCwd && rootCwd && (sessionCwd === rootCwd || sessionCwd.startsWith(`${rootCwd}/`))) {
    return true;
  }
  const sKey = canonicalProjectKey(session.project);
  if (!sKey) return false;
  const candidates = [project, rootCwd ? rootCwd.split("/").pop() : ""]
    .map(canonicalProjectKey)
    .filter(Boolean);
  return candidates.includes(sKey);
}

function buildTranscriptAgentRow(session, {
  client,
  clientLabel,
  source,
  failed,
  hasPendingRotation,
  now,
  timeZone,
  formatModel,
  missionProject,
  missionRootCwd,
}) {
  const state = hasPendingRotation ? "waiting_human" : session?.state ?? (failed ? "unknown" : "idle");
  const clock = session ? formatClock(session.at, now, timeZone) : t("common.noReading");
  const timeLabel = state === "working" ? formatRelativeAge(session.at, now, timeZone) : clock;
  const rawModel = sanitizeText(session?.model) || null;
  const model = rawModel && formatModel ? formatModel(rawModel, rawModel) : rawModel;
  const project = sanitizeText(session?.project) || null;
  const rawTitle = sanitizeText(session?.title);
  const title = rawTitle ? (rawTitle.length > 60 ? `${rawTitle.slice(0, 59).trimEnd()}…` : rawTitle) : null;
  const task = title || project || t(hasPendingRotation ? "agent.task.rotationPending" : session ? "agent.task.localSession" : failed ? "agent.task.readFailed" : "agent.task.noRecentSession");
  const isMissionProject = session ? isSameMissionProject(session, { project: missionProject, missionRootCwd }) : false;
  const stateLabel = state === "working" ? { key: "agent.state.workingAge", vars: { age: timeLabel } }
    : state === "waiting_human" ? { key: "agent.state.waitingHuman", vars: {} }
    : state === "unknown" ? { key: "agent.state.unknown", vars: {} }
    : session ? { key: "agent.state.finishedAt", vars: { clock } } : { key: "agent.state.idle", vars: {} };
  const stateText = tLabel(stateLabel);
  const sessionId = typeof session?.id === "string" && session.id ? session.id : null;
  const atMs = session?.at;
  const isStaleIdle = state === "idle" && Number.isFinite(atMs) && now - atMs > TWO_HOURS_MS;
  return {
    client,
    clientLabel,
    sessionId,
    sessionKey: sessionId ? `${client}:${sessionId}` : client,
    name: model ? `${clientLabel} · ${model}` : clientLabel,
    state,
    isStaleIdle,
    stateText,
    stateLabel,
    model,
    project,
    title,
    isMissionProject,
    task,
    detail: `${task} · ${stateText}`,
    at: session ? new Date(session.at).toISOString() : null,
    clock,
    timeLabel,
    source,
  };
}

function classifyAgyConversationState({ status, show, transcriptMeta, chosen, showError, now }) {
  if (status?.daemonUp === false) {
    return { state: "unknown", reason: "daemon parado", finishedAt: null };
  }
  const steps = Array.isArray(show?.steps) ? show.steps : null;
  if (!steps || steps.length === 0) {
    const reason = showError
      ? `agy show ${showError}`
      : show
        ? "passos indisponíveis"
        : "conversa não consultada";
    return { state: "unknown", reason, finishedAt: null };
  }

  const lastStep = steps.at(-1);
  const st = lastStep?.status;
  const stUpper = typeof st === "string" ? st.toUpperCase() : "";
  // Antigravity SQLite statuses 1/2/8 represent pending, running, or streaming steps.
  const isInProgressStatus =
    st === 1 ||
    st === 2 ||
    st === 8 ||
    stUpper === "RUNNING" ||
    stUpper === "PENDING" ||
    stUpper === "BUSY" ||
    stUpper === "WAITING" ||
    stUpper === "STREAMING";
  if (isInProgressStatus) {
    return { state: "working", reason: "passo em andamento", finishedAt: null };
  }

  const lastStepAt = pickLastStepAt({ show, transcriptMeta });
  const lastStepMs = lastStepAt ? Date.parse(lastStepAt) : NaN;
  const recentStep = Number.isFinite(lastStepMs) && now - lastStepMs <= AGY_RECENT_STEP_MS;
  const isFailedStatus =
    (st === 4 || st === 6 || stUpper === "ERROR" || stUpper === "CANCELLED" || stUpper === "CANCELED") &&
    lastStep?.step_type !== 132;

  if (recentStep && !isFailedStatus) {
    return { state: "working", reason: "último passo há menos de 2 min", finishedAt: null };
  }

  const isDoneStatus = st === 3 || stUpper === "DONE";
  const stepType = lastStep?.step_type;
  const isTerminalType = stepType === 15 || stepType === 17 || stepType === undefined;
  const finishedAt = pickFinishedAt({ show, transcriptMeta, chosen });

  if (isDoneStatus && isTerminalType) {
    return { state: "idle", reason: "concluída", finishedAt };
  }

  if (isDoneStatus && stepType === 132) {
    return { state: "unknown", reason: "interrompida após ferramenta", finishedAt };
  }

  return { state: "unknown", reason: "estado de passo desconhecido", finishedAt };
}

function buildAgyAgentRow({ agyProbe, now, timeZone, hasPendingRotation }) {
  const status = agyProbe?.status;
  const entries = Array.isArray(agyProbe?.ledger) ? agyProbe.ledger : [];
  const chosen = agyProbe?.chosen ?? pickLatestLedgerEntry(entries);
  const show = agyProbe?.show ?? null;
  const transcriptMeta = agyProbe?.transcriptMeta ?? null;

  if (!status && !chosen && !show) {
    return {
      client: "antigravity",
      clientLabel: "Antigravity",
      sessionId: null,
      sessionKey: "antigravity",
      name: "Antigravity",
      state: hasPendingRotation ? "waiting_human" : "unknown",
      model: null,
      task: t("agent.task.noActiveConversation"),
      stateText: t(hasPendingRotation ? "agent.state.waitingHuman" : "agent.state.unknown"),
      stateLabel: { key: hasPendingRotation ? "agent.state.waitingHuman" : "agent.state.unknown", vars: {} },
      detail: `estado desconhecido · sonda agy ${agyProbe?.error ?? "indisponível"}`,
      source: "pathos agent status/ledger",
      at: null,
      clock: t("common.noReading"),
      timeLabel: t("common.noReading"),
    };
  }

  const classified = hasPendingRotation
    ? { state: "waiting_human", reason: "rotação pendente", finishedAt: null }
    : classifyAgyConversationState({
        status,
        show,
        transcriptMeta,
        chosen,
        showError: agyProbe?.showError,
        now,
      });

  const state = classified.state;
  const chosenMs = chosen?.ts ? Date.parse(chosen.ts) : NaN;
  const finishedMs = classified.finishedAt ? Date.parse(classified.finishedAt) : NaN;
  const refMs = state === "idle" && Number.isFinite(finishedMs) ? finishedMs : chosenMs;
  const refIso =
    state === "idle" && classified.finishedAt
      ? classified.finishedAt
      : chosen?.ts ?? null;
  const timeStr = Number.isFinite(refMs) ? formatClock(refMs, now, timeZone) : "";
  const workingAgeLabel = relativeAgeLabel(refMs, now, timeZone);
  const workingAge = workingAgeLabel.key === "common.clock" ? workingAgeLabel.vars.clock : tLabel(workingAgeLabel);

  const showModel = Array.isArray(show?.ran_models) && show.ran_models.length
    ? show.ran_models.at(-1)?.model
    : null;
  const model = chosen?.ran_model
    ? sanitizeText(chosen.ran_model)
    : showModel
      ? sanitizeText(showModel)
      : null;
  const title = chosen?.title ? sanitizeText(chosen.title) : "";

  let detail;
  let stateLabel;
  if (state === "working") {
    detail = title || t("agent.detail.running");
    stateLabel = workingAgeLabel.key === "common.now"
      ? { key: "agent.state.workingNow", vars: {} }
      : { key: "agent.state.workingAge", vars: { age: workingAge } };
  } else if (state === "idle") {
    stateLabel = timeStr ? { key: "agent.state.finishedAt", vars: { clock: timeStr } } : { key: "agent.state.finished", vars: {} };
    detail = title ? `${tLabel(stateLabel)} · ${title}` : tLabel(stateLabel);
  } else if (state === "waiting_human") {
    stateLabel = timeStr ? { key: "agent.state.waitingHumanSince", vars: { clock: timeStr } } : { key: "agent.state.waitingHuman", vars: {} };
    detail = tLabel(stateLabel);
  } else {
    stateLabel = timeStr ? { key: "agent.state.unknownSince", vars: { clock: timeStr } } : { key: "agent.state.unknown", vars: {} };
    detail = `${tLabel(stateLabel)} · ${classified.reason}`;
  }
  const stateText = tLabel(stateLabel);

  const sourceParts = [];
  if (status) sourceParts.push("agy status");
  if (chosen) sourceParts.push("ledger");
  if (show) sourceParts.push("show");
  if (transcriptMeta?.at) sourceParts.push("transcript");

  const conversationId = typeof chosen?.conversationId === "string" && chosen.conversationId
    ? chosen.conversationId
    : null;
  const isStaleIdle = state === "idle" && Number.isFinite(refMs) && now - refMs > TWO_HOURS_MS;

  return {
    client: "antigravity",
    clientLabel: "Antigravity",
    sessionId: conversationId,
    sessionKey: conversationId ? `antigravity:${conversationId}` : "antigravity",
    name: model ? `Antigravity · ${model}` : "Antigravity",
    state,
    isStaleIdle,
    model,
    isMissionProject: true,
    task: title || t("agent.task.noActiveConversation"),
    stateText,
    stateLabel,
    detail,
    source: sourceParts.join(" + ") || "pathos agent",
    at: refIso,
    clock: timeStr || t("common.noReading"),
    timeLabel: state === "working" ? workingAge : timeStr || t("common.noReading"),
  };
}

export function resolveMainRepoRoot(startDir) {
  let cur = resolve(startDir);
  for (let i = 0; i < 8; i += 1) {
    const dotGit = join(cur, ".git");
    if (existsSync(dotGit)) {
      try {
        const st = statSync(dotGit);
        if (st.isDirectory()) return cur;
        if (st.isFile()) {
          const text = readFileSync(dotGit, "utf8");
          const m = text.match(/^gitdir:\s*(.+)$/im);
          if (m) {
            const gitDir = resolve(cur, m[1].trim());
            const commondirPath = join(gitDir, "commondir");
            if (existsSync(commondirPath)) {
              const commonRel = readFileSync(commondirPath, "utf8").trim();
              if (commonRel) {
                const commonGitDir = resolve(gitDir, commonRel);
                if (basename(commonGitDir).toLowerCase() === ".git") {
                  return dirname(commonGitDir);
                }
                return commonGitDir;
              }
            }
            const wtMatch = gitDir.match(/^(.*?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/i);
            if (wtMatch) return wtMatch[1];
          }
          return cur;
        }
      } catch {
        return cur;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolve(startDir);
}

export function resolveEthosProjectsRoot({
  projectsRoot,
  configPath,
  env = process.env,
  appDataDir,
  repoDir,
} = {}) {
  if (typeof projectsRoot === "string" && projectsRoot.trim()) {
    return resolve(projectsRoot.trim());
  }
  const envRoot = typeof env?.PANORAMA_PROJECTS_ROOT === "string" ? env.PANORAMA_PROJECTS_ROOT.trim() : "";
  if (envRoot) {
    return resolve(envRoot);
  }
  const baseAppData = typeof appDataDir === "string" && appDataDir.trim()
    ? appDataDir.trim()
    : typeof env?.APPDATA === "string" && env.APPDATA.trim()
      ? env.APPDATA.trim()
      : "";
  const cfgPath = typeof configPath === "string" && configPath.trim()
    ? resolve(configPath.trim())
    : baseAppData
      ? join(baseAppData, "pathos-panorama", "config.json")
      : "";
  if (cfgPath && existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, "utf8"));
      if (typeof parsed?.projectsRoot === "string" && parsed.projectsRoot.trim()) {
        return resolve(parsed.projectsRoot.trim());
      }
    } catch {
      // Ignora config.json inválido ou ilegível.
    }
  }
  const baseRepoDir = repoDir
    ? resolve(repoDir)
    : resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return dirname(resolveMainRepoRoot(baseRepoDir));
}

const CP1252_REVERSE = new Map([
  ["\u20ac", 0x80], ["\u201a", 0x82], ["\u0192", 0x83], ["\u201e", 0x84], ["\u2026", 0x85],
  ["\u2020", 0x86], ["\u2021", 0x87], ["\u02c6", 0x88], ["\u2030", 0x89], ["\u0160", 0x8a],
  ["\u2039", 0x8b], ["\u0152", 0x8c], ["\u017d", 0x8e], ["\u2018", 0x91], ["\u2019", 0x92],
  ["\u201c", 0x93], ["\u201d", 0x94], ["\u2022", 0x95], ["\u2013", 0x96], ["\u2014", 0x97],
  ["\u02dc", 0x98], ["\u2122", 0x99], ["\u0161", 0x9a], ["\u203a", 0x9b], ["\u0153", 0x9c],
  ["\u017e", 0x9e], ["\u0178", 0x9f],
]);

/**
 * Conserta texto UTF-8 que foi lido como cp1252 e regravado ("IntegraÃ§Ã£o" -> "Integração").
 * Só troca quando a releitura é UTF-8 válido; senão devolve o original.
 */
export function repairMojibake(value) {
  const text = String(value ?? "");
  if (!/[\u00c2-\u00f4][\u0080-\u00bf\u0152-\u2122]/.test(text)) return text;
  const bytes = [];
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code <= 0xff) bytes.push(code);
    else if (CP1252_REVERSE.has(ch)) bytes.push(CP1252_REVERSE.get(ch));
    else return text;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return text;
  }
}

const ETHOS_CATALOG_TIMEOUT_MS = 8000;
const ETHOS_CATALOG_TTL_MS = 60_000;
let ethosCatalogCache = { key: "", atMs: 0, fichas: null };

/**
 * Lê as fichas gravadas no catálogo do PATHOS (`pathos memory ficha list --all --json`).
 * Devolve `null` quando o CLI falha; a lista fica em cache por um minuto.
 */
export async function probeEthosCatalog({
  pathosCli,
  cwd,
  timeoutMs = ETHOS_CATALOG_TIMEOUT_MS,
  ttlMs = ETHOS_CATALOG_TTL_MS,
  now = Date.now(),
  run = execFileAsync,
} = {}) {
  if (!pathosCli) return null;
  const key = `${pathosCli}|${cwd ?? ""}`;
  if (ethosCatalogCache.key === key && ethosCatalogCache.fichas && now - ethosCatalogCache.atMs < ttlMs) {
    return ethosCatalogCache.fichas;
  }
  try {
    const res = await run(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", pathosCli, "memory", "ficha", "list", "--all", "--json"],
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: "buffer" }
    );
    const raw = Buffer.isBuffer(res.stdout) ? res.stdout.toString("utf8") : String(res.stdout ?? "");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    const fichas = Array.isArray(parsed?.fichas) ? parsed.fichas : null;
    if (fichas) ethosCatalogCache = { key, atMs: now, fichas };
    return fichas;
  } catch {
    return null;
  }
}

export function resetEthosCatalogCache() {
  ethosCatalogCache = { key: "", atMs: 0, fichas: null };
}

function ethosVerdictFromText(body) {
  return /\bErrad[oa]\b/i.test(body) ? "errado" : /\bCert[oa]\b/i.test(body) ? "certo" : "";
}

function ethosDedupKey(project, title) {
  return `${canonicalProjectKey(project)}|${String(title ?? "").toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/**
 * Fichas do agente, de duas fontes juntas e sem duplicar:
 * - catálogo do PATHOS (`catalogFichas`, schema pathos-ficha-v1);
 * - arquivos `.agent/FICHA-AGENTE-*.md` nos projetos irmãos
 *   (primeira linha = título; linhas "- " = afirmações).
 * Sem placar acumulado (decisão panorama-ficha-sem-placar).
 */
export function readEthosFichas({
  projectsRoot,
  configPath,
  env = process.env,
  appDataDir,
  repoDir,
  currentProject = null,
  catalogFichas = null,
  limit = 5,
  scanFiles = true,
} = {}) {
  const currentKey =
    currentProject && currentProject !== "sem projeto" ? canonicalProjectKey(currentProject) : "";
  const fichas = [];
  const seen = new Set();
  if (Array.isArray(catalogFichas)) {
    for (const entry of catalogFichas) {
      if (!entry || typeof entry !== "object") continue;
      const project = sanitizeText(repairMojibake(entry.project || "")) || "sem projeto";
      const title = sanitizeText(repairMojibake(entry.title || entry.id || ""));
      const atMs = Date.parse(entry.at);
      const items = (Array.isArray(entry.lines) ? entry.lines : []).map((line) => {
        const body = sanitizeText(repairMojibake(typeof line === "string" ? line : line?.text ?? ""));
        const v = typeof line === "object" ? line?.verdict : "";
        const verdict = v === "wrong" ? "errado" : v === "right" ? "certo" : ethosVerdictFromText(body);
        return { text: body, verdict };
      }).filter((it) => it.text);
      const key = ethosDedupKey(project, title);
      if (seen.has(key)) continue;
      seen.add(key);
      fichas.push({
        project,
        isOtherProject: Boolean(currentKey && canonicalProjectKey(project) !== currentKey),
        source: "catalog",
        id: String(entry.id ?? ""),
        file: "",
        path: "",
        title,
        mission: sanitizeText(entry.mission || ""),
        stage: sanitizeText(entry.stage || ""),
        origin: sanitizeText(entry.origin || ""),
        items,
        mtimeMs: Number.isFinite(atMs) ? atMs : 0,
      });
    }
  }
  const rootDir = scanFiles ? resolveEthosProjectsRoot({ projectsRoot, configPath, env, appDataDir, repoDir }) : null;
  let dirs = [];
  if (rootDir) try { dirs = readdirSync(rootDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { dirs = []; }
  for (const d of dirs) {
    const agentDir = join(rootDir, d.name, ".agent");
    let files = [];
    try { files = readdirSync(agentDir).filter((f) => /^FICHA-AGENTE-.*\.md$/i.test(f)); } catch { continue; }
    for (const f of files) {
      const path = join(agentDir, f);
      try {
        const text = readFileSync(path, "utf8");
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const title = sanitizeText((lines.find((l) => !l.startsWith("- ")) || f).replace(/^#+\s*/, ""));
        const key = ethosDedupKey(d.name, title);
        if (seen.has(key)) continue;
        const items = lines.filter((l) => l.startsWith("- ")).map((l) => {
          const body = sanitizeText(l.slice(2));
          return { text: body, verdict: ethosVerdictFromText(body) };
        });
        const isOtherProject = Boolean(currentKey && canonicalProjectKey(d.name) !== currentKey);
        seen.add(key);
        fichas.push({
          project: d.name,
          isOtherProject,
          source: "file",
          file: f,
          path,
          title,
          items,
          mtimeMs: statSync(path).mtimeMs,
        });
      } catch { /* ficha ilegível: ignora */ }
    }
  }
  // O limite vale por grupo: o projeto atual não some atrás das fichas de outros projetos.
  const sorted = fichas.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const current = sorted.filter((f) => !f.isOtherProject).slice(0, limit);
  const others = sorted.filter((f) => f.isOtherProject).slice(0, limit);
  return [...current, ...others].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function buildAgentsSnapshot({
  claudeProbe,
  codexProbe,
  agyProbe,
  pendingClients = new Set(),
  project = null,
  cwd = null,
  stageLabel = null,
  latestProofText = null,
  now = Date.now(),
  timeZone = DEFAULT_TIMEZONE,
} = {}) {
  const missionRootCwd = cwd ?? null;
  const claude = claudeProbe ?? { sessions: [], failed: true };
  const claudeSessions = Array.isArray(claude.sessions) ? claude.sessions : [];
  const activeClaude = claudeSessions.filter((session) => session.state === "working").slice(0, 3);
  const claudeRowOptions = {
    client: "claude",
    clientLabel: "Claude",
    source: "sessões locais do Claude",
    failed: Boolean(claude.failed),
    now,
    timeZone,
    formatModel: formatModelName,
    missionProject: project,
    missionRootCwd,
  };
  const claudeSummary = buildTranscriptAgentRow(
    activeClaude[0] ?? (claude.failed ? null : claudeSessions[0]),
    {
      ...claudeRowOptions,
      hasPendingRotation: pendingClients.has("claude"),
    }
  );
  const claudeSessionRows = activeClaude.map((session) =>
    buildTranscriptAgentRow(session, claudeRowOptions)
  );

  const codex = codexProbe ?? { sessions: [], failed: true };
  const codexSessions = Array.isArray(codex.sessions) ? codex.sessions : [];
  const activeCodex = codexSessions.filter((session) => session.state === "working").slice(0, 3);
  const codexRowOptions = {
    client: "codex",
    clientLabel: "Codex",
    source: "sessões locais do Codex",
    failed: Boolean(codex.failed),
    now,
    timeZone,
    missionProject: project,
    missionRootCwd,
  };
  const codexSummary = buildTranscriptAgentRow(
    activeCodex[0] ?? (codex.failed ? null : codexSessions[0]),
    {
      ...codexRowOptions,
      hasPendingRotation: pendingClients.has("codex"),
    }
  );
  const codexSessionRows = activeCodex.map((session) =>
    buildTranscriptAgentRow(session, codexRowOptions)
  );
  const agySummary = buildAgyAgentRow({
    agyProbe,
    now,
    timeZone,
    hasPendingRotation: pendingClients.has("antigravity"),
  });
  if (stageLabel) agySummary.stage = stageLabel;
  if (latestProofText) agySummary.lastProof = latestProofText;

  const agents = [claudeSummary, agySummary, codexSummary];

  const sessionStates = {};
  for (const session of claudeSessions) {
    if (session?.id) sessionStates[`claude:${session.id}`] = session.state;
  }
  for (const session of codexSessions) {
    if (session?.id) sessionStates[`codex:${session.id}`] = session.state;
  }
  if (agySummary.sessionKey) {
    sessionStates[agySummary.sessionKey] = agySummary.state;
  }

  return {
    agents,
    claudeSessionRows,
    codexSessionRows,
    sessionStates,
    hasWorking: [...agents, ...claudeSessionRows, ...codexSessionRows].some(
      (a) => a?.state === "working"
    ),
  };
}

export function formatQuotaWindowUsed(entry, name, windowLabelFn, client = "") {
  const fallbackBase = entry?.windowMinutes === 300
    ? "5h"
    : entry?.windowMinutes === 10080
      ? "sem"
      : Number.isFinite(entry?.windowMinutes)
        ? entry.windowMinutes >= 1440
          ? `${Math.round(entry.windowMinutes / 1440)}d`
          : `${Math.round(entry.windowMinutes / 60)}h`
        : "";
  const raw = String((windowLabelFn ? windowLabelFn(entry, name) : "") || fallbackBase || name || "cota").trim();
  const [baseToken, ...rest] = raw.split("·");
  let scope = rest.join("·").trim();
  if (client === "antigravity" && scope.toLowerCase() === "gemini") scope = "";

  if (baseToken === "sem") {
    return scope ? t("consumo.quota.used.weekScope", { scope }) : t("consumo.quota.used.week");
  }
  const hMatch = baseToken.match(/^(\d+)h$/i);
  if (hMatch) {
    const n = Number(hMatch[1]);
    return t(scope ? "consumo.quota.used.hoursScope" : "consumo.quota.used.hours", { n, scope });
  }
  const dMatch = baseToken.match(/^(\d+)d$/i);
  if (dMatch) {
    const n = Number(dMatch[1]);
    return t(scope ? "consumo.quota.used.daysScope" : "consumo.quota.used.days", { n, scope });
  }
  return t(scope ? "consumo.quota.used.namedScope" : "consumo.quota.used.named", { window: baseToken, scope });
}

function buildQuotaMeters({ client, label, quotaObj, quotaEntriesFn, windowLabelFn, resetLabelFn, sourcePrefix, now, timeZone }) {
  const entries = quotaObj ? quotaEntriesFn(quotaObj) : [];
  if (!entries.length) {
    return [
      {
        id: `${client}-sem-leitura`,
        client,
        label: t("consumo.quota.label", { client: label, window: t("consumo.quota.name") }),
        usedPercent: null,
        resetLabel: "",
        observedAt: null,
        source: t("common.noReading"),
      },
    ];
  }
  return entries.map(([name, entry]) => {
    const used = Math.min(100, Math.max(0, Math.round(entry.usedPercent)));
    const reset = resetLabelFn(entry.resetsAt, now, timeZone);
    const obsMs = Number.isFinite(entry.observedAt) ? entry.observedAt * 1000 : NaN;
    const obsClock = Number.isFinite(obsMs) ? formatClock(obsMs, now, timeZone) : "";
    const source = sourcePrefix
      ? (obsClock ? `${sourcePrefix} · ${obsClock}` : sourcePrefix)
      : t("consumo.quota.pathosSource", { client });
    return {
      id: `${client}-${name}`,
      client,
      window: name,
      label: t("consumo.quota.label", { client: label, window: formatQuotaWindowUsed(entry, name, windowLabelFn, client) }),
      usedPercent: used,
      resetLabel: reset ? t("consumo.quota.renewsAt", { time: reset }) : "",
      observedAt: Number.isFinite(obsMs) ? new Date(obsMs).toISOString() : null,
      observedClock: obsClock,
      source,
    };
  });
}

function agyGroupToQuotaObj(group, prefix) {
  if (!group || typeof group !== "object") return null;
  const out = {};
  if (group.h5) out[`${prefix}_5h`] = { ...group.h5, windowMinutes: 300 };
  if (group.weekly) out[`${prefix}_weekly`] = { ...group.weekly, windowMinutes: 10080 };
  return Object.keys(out).length ? out : null;
}

/**
 * Pure model builder from already-read PATHOS sources (testable with fixtures).
 */
function buildSessionContext(usageEntries, now, timeZone) {
  const recent = (usageEntries ?? [])
    .filter((e) => e?.measuredAt && Number.isFinite(e?.context?.inputTokens))
    .sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt))[0];

  if (!recent) {
    return {
      available: false,
      inputTokens: null,
      windowTokens: null,
      usedPercent: null,
      autocompactAt: AUTOCOMPACT_TOKENS,
      client: null,
      model: null,
      at: null,
      timeLabel: "sem leitura",
      source: "usage sample não rodou",
    };
  }

  const ms = Date.parse(recent.measuredAt);
  const inputTokens = recent.context.inputTokens;
  const windowTokens = Number.isFinite(recent.context.windowTokens) && recent.context.windowTokens > 0
    ? recent.context.windowTokens
    : null;
  const usedPercent = windowTokens !== null ? Math.min(100, Math.round((inputTokens / windowTokens) * 100)) : null;

  return {
    available: true,
    inputTokens,
    windowTokens,
    usedPercent,
    autocompactAt: AUTOCOMPACT_TOKENS,
    client: recent.client,
    model: recent.currentModel ?? recent.client,
    at: recent.measuredAt,
    timeLabel: formatClock(ms, now, timeZone),
    source: `usage report (${recent.source ?? recent.client})`,
  };
}

// TODO(integração A): sem panorama-gastos.mjs, a seção de gastos fica indisponível e o
// contexto da sessão vem direto do usage report, como no painel público antes da fusão.
function buildGastosSection(raw, { now, timeZone }) {
  if (gastosModule?.buildGastosSection) return gastosModule.buildGastosSection(raw, { now, timeZone });
  const usageEntries = Array.isArray(raw?.usageReport) ? raw.usageReport : [];
  const latestBySession = new Map();
  for (const entry of usageEntries) {
    if (!entry?.session) continue;
    const prev = latestBySession.get(entry.session);
    if (!prev || Date.parse(entry.measuredAt ?? 0) >= Date.parse(prev.measuredAt ?? 0)) {
      latestBySession.set(entry.session, entry);
    }
  }
  const usageSessions = [...latestBySession.values()]
    .sort((a, b) => Date.parse(b.measuredAt ?? 0) - Date.parse(a.measuredAt ?? 0))
    .map((entry) => ({
      sessionShort: String(entry.session).slice(0, 8),
      client: entry.client,
      model: entry.currentModel ?? entry.client,
      totalTokens: entry.totalTokens ?? null,
      inputTokens: entry.inputTokens ?? null,
      cacheReadTokens: entry.cacheReadTokens ?? null,
      cacheCreationTokens: entry.cacheCreationTokens ?? null,
      outputTokens: entry.outputTokens ?? null,
      reasoningOutputTokens: entry.reasoningOutputTokens ?? null,
      contextInputTokens: entry.context?.inputTokens ?? null,
      contextWindowTokens: entry.context?.windowTokens ?? null,
      estimatedUsd: Number.isFinite(entry.estimatedUsd) ? entry.estimatedUsd : null,
      measuredAt: entry.measuredAt ?? null,
      timeLabel: entry.measuredAt ? formatClock(entry.measuredAt, now, timeZone) : "sem horário",
      source: entry.source ?? "usage report",
    }));

  return {
    available: false,
    reason: "panorama-gastos.mjs ausente",
    context: buildSessionContext(usageEntries, now, timeZone),
    sessions: usageSessions,
  };
}

// Sem panorama-gastos.mjs, só o grupo Gemini é lido (parseGeminiQuotaRaw); Claude/GPT do Antigravity fica sem leitura.
function parseAgyAllQuotaGroups(input, observedAtMs) {
  if (gastosModule?.parseAgyAllQuotaGroups) return gastosModule.parseAgyAllQuotaGroups(input, observedAtMs);
  const gemini = parseGeminiQuotaRaw(input, observedAtMs);
  return gemini ? { gemini: { h5: gemini.gemini_5h ?? null, weekly: gemini.gemini_weekly ?? null } } : null;
}

// A stage is done when its head is closed, carries a stage-closed signal, or is a passing test.
function isStageDone(s) {
  return s.state === "closed" || Boolean(s.stageClosed) || (s.kind === "test" && s.state === "pass");
}

export function buildModel(raw, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const quotaEntriesFn = options.quotaEntries ?? quotaEntries;
  const windowLabelFn = options.windowLabel ?? windowLabel;
  const resetLabelFn = options.resetLabel ?? resetLabel;

  const status = raw?.status ?? { enrolled: false, project: null, records: [] };
  const project = status.project ?? raw?.decisions?.project ?? null;
  const allDecisions = Array.isArray(raw?.decisions?.decisions) ? raw.decisions.decisions : [];
  const showsById = raw?.showsById ?? {};
  const rotateStatus = raw?.rotateStatus ?? { bindings: [], pending: [] };
  const usageEntries = Array.isArray(raw?.usageReport) ? raw.usageReport : [];
  const promises = Array.isArray(raw?.promises) ? raw.promises : [];

  // 1. North (user + project)
  const userNorthDecision = userNorth(allDecisions.filter((d) => d.project === "user"));
  const projectNorthDecision = projectNorth(allDecisions.filter((d) => d.project === project && d.project !== "user"));

  const userSintonia = parseSintoniaText(raw?.userSintoniaText);
  const projectSintonia = parseSintoniaText(raw?.projectSintoniaText);

  const north = {
    userQuote: userNorthDecision
      ? sanitizeText(northText(userNorthDecision))
      : null,
    userConfirmedAt: userNorthDecision ? formatShortDate(userNorthDecision.at, timeZone) : null,
    userDecisionId: userNorthDecision?.id ?? null,
    projectNorth: projectNorthDecision
      ? sanitizeText(northText(projectNorthDecision))
      : null,
    projectConfirmedAt: projectNorthDecision ? formatShortDate(projectNorthDecision.at, timeZone) : null,
  };

  // 2. Enrich memory status records with memory show
  const rawRecords = Array.isArray(status.records) ? status.records : [];
  const enrichedByRevision = new Map();
  const enrichedById = new Map();

  for (const rec of rawRecords) {
    const history = Array.isArray(showsById[rec.id]) ? showsById[rec.id] : [];
    const headRevId = rec.revisions?.[0]?.revision;
    const head =
      history.find((item) => item.revision === headRevId) ??
      history.filter((item) => !rec.scope || item.scope === rec.scope).at(-1) ??
      {
        id: rec.id,
        kind: rec.checkpoint ? "next" : "reference",
        state: rec.revisions?.[0]?.state ?? "open",
        scope: rec.scope ?? "project",
        origin: "desconhecido",
        title: rec.revisions?.[0]?.title ?? rec.id,
        detail: "",
        build: "",
        environment: rec.environment ?? "",
        evidence: { label: "", status: "unavailable" },
        checkpoint: rec.checkpoint ? { version: 1, run: "", next: "" } : undefined,
        revision: headRevId ?? "",
        at: null,
      };
    const item = {
      ...head,
      conflict: Boolean(rec.conflict),
      revisionsCount: rec.revisions?.length ?? 1,
      isCheckpoint: Boolean(rec.checkpoint || head.checkpoint),
      // The checkpoint stays state "open" on disk; closure is a stage-closed signal bound to the head revision.
      stageClosed: Boolean(rec.stageClosed) && !rec.conflict,
    };
    enrichedById.set(`${rec.scope ?? ""}|${rec.id}`, item);
    if (item.revision) enrichedByRevision.set(item.revision, item);
  }

  // Verificar prova vigente de cada registro (decisões approved vivem em Regras ativas; resolvidos vão para Histórico)
  const changes = [];
  const resolvedHistory = [];
  for (const item of enrichedById.values()) {
    if (item.ficha || item.kind === "decision") continue;
    let proofStatus = "neutral";
    if (item.conflict || item.state === "fail") {
      proofStatus = "fail";
    } else if (item.kind === "test") {
      if (item.state === "pass" && item.evidence?.status !== "unavailable") {
        proofStatus = "pass";
      } else {
        proofStatus = "open";
      }
    } else if (item.kind === "next" || item.kind === "pending" || item.isCheckpoint) {
      const proofRev = item.checkpoint?.proof;
      const proofRec = proofRev ? enrichedByRevision.get(proofRev) : null;
      const proofValid =
        Boolean(proofRec) &&
        !proofRec.conflict &&
        proofRec.kind === "test" &&
        proofRec.state === "pass" &&
        proofRec.evidence?.status !== "unavailable" &&
        proofRec.build === item.build &&
        proofRec.environment === item.environment;

      const closed = item.state === "closed" || item.stageClosed;
      if (proofValid && closed) {
        proofStatus = "pass";
      } else if (closed) {
        proofStatus = "neutral";
      } else {
        proofStatus = "open";
      }
    }

    const sourceParts = [
      item.origin,
      item.build || null,
      item.environment || null,
      item.evidence?.label || null,
    ].filter(Boolean);

    const entry = {
      id: item.id,
      kind: item.kind,
      state: item.state,
      scope: item.scope,
      title: sanitizeText(item.title),
      detail: sanitizeText(item.detail),
      revision: item.revision,
      shortRev: item.revision ? item.revision.slice(0, 8) : "",
      at: item.at,
      timeLabel: item.at ? formatClock(item.at, now, timeZone) : t("common.noTime"),
      source: sanitizeText(sourceParts.join(" · ")) || "memory status",
      evidence: item.evidence ?? { label: "", status: "unavailable" },
      checkpoint: item.checkpoint ?? null,
      conflict: item.conflict,
      stageClosed: item.stageClosed,
      proofStatus,
      seenRetract: proofStatus === "pass" || proofStatus === "neutral",
    };

    const atMs = item.at ? Date.parse(item.at) : NaN;
    const isOldProof = item.kind === "test" && proofStatus === "pass" && Number.isFinite(atMs) && now - atMs > DAY_24H_MS;
    const isClosedStage = item.state === "closed";

    if (isOldProof || isClosedStage) {
      resolvedHistory.push({
        ...entry,
        historyType: isClosedStage ? "stage" : "proof",
        resolvedReasonKey: isClosedStage ? "work.history.stageClosed" : "work.history.proofOver24h",
      });
    } else {
      changes.push(entry);
    }
  }

  changes.sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : 0;
    const tb = b.at ? Date.parse(b.at) : 0;
    return tb - ta || a.id.localeCompare(b.id);
  });

  for (const d of allDecisions) {
    if (d.state === "superseded" || d.state === "rejected") {
      resolvedHistory.push({
        id: d.id,
        kind: "decision",
        state: d.state,
        scope: d.scope,
        title: sanitizeText(d.title),
        detail: sanitizeText(d.detail),
        at: d.at,
        timeLabel: d.at ? formatClock(d.at, now, timeZone) : formatShortDate(d.at, timeZone),
        source: t("work.decision.source", { origin: d.origin ?? "pathos" }),
        proofStatus: "neutral",
        historyType: "decision",
        resolvedReasonKey: d.state === "rejected" ? "work.decision.rejected" : "work.decision.superseded",
      });
    }
  }

  // 3. Decisões pendentes & Falhas ativas (únicos lugares com terracota!)
  const decisionsPending = [];
  for (const d of allDecisions) {
    if (d.state === "proposed") {
      decisionsPending.push({
        id: d.id,
        title: sanitizeText(d.title),
        detail: sanitizeText(d.detail),
        at: d.at,
        timeLabel: d.at ? formatClock(d.at, now, timeZone) : t("common.noTime"),
        source: t("work.decision.proposedSource", { origin: d.origin ?? "pathos" }),
        kind: "proposed-decision",
      });
    }
  }
  for (const ch of changes) {
    if (ch.conflict) {
      decisionsPending.push({
        id: `conflict-${ch.id}`,
        title: t("work.decision.conflictTitle", { id: ch.id }),
        detail: ch.title,
        at: ch.at,
        timeLabel: ch.timeLabel,
        source: t("work.decision.conflictSource"),
        command: `pathos memory resolve ${ch.id} --keep <revisao> --origin <cliente>`,
        kind: "conflict",
      });
    }
  }
  for (const req of rotateStatus.pending ?? []) {
    decisionsPending.push({
      id: `rotate-${req.seq}`,
      title: t("work.stage.rotationPending", { client: req.client, mission: req.mission, stage: req.stage }),
      detail: t("work.stage.rotationReason", { reason: req.reason }),
      at: req.at,
      timeLabel: req.at ? formatClock(req.at, now, timeZone) : t("common.noTime"),
      source: t("work.stage.rotationSource", { client: req.client }),
      command: `pathos memory rotate resume --client ${req.client} --session <nova> --pick ${req.seq}`,
      kind: "rotate",
    });
  }

  const failures = [];
  const parsedHeadlightErr = parseHeadlightError(raw?.headlightError);
  if (parsedHeadlightErr) failures.push(parsedHeadlightErr);
  for (const ch of changes) {
    if (ch.kind === "test" && ch.state === "fail") {
      failures.push({
        id: `fail-${ch.id}`,
        title: ch.title,
        detail: ch.detail,
        at: ch.at,
        timeLabel: ch.timeLabel,
        source: ch.source,
        command: "",
      });
    }
  }

  // 4. Who is working
  const pendingClients = new Set((rotateStatus.pending ?? []).map((p) => p.client));
  const missionRootCwd = options.cwd ?? null;
  const claude = raw?.claudeProbe ?? { sessions: [], failed: true };
  const codex = raw?.codexProbe ?? { sessions: [], failed: true };
  const {
    agents,
    claudeSessionRows,
    codexSessionRows,
    sessionStates,
  } = buildAgentsSnapshot({
    claudeProbe: claude,
    codexProbe: codex,
    agyProbe: raw?.agyProbe,
    pendingClients,
    project,
    cwd: missionRootCwd,
    now,
    timeZone,
  });

  const activeAllRecords = [...changes, ...resolvedHistory];
  // 5. Missão ativa e Mandala com 1 anel por etapa (mesmo scope)
  const latestCheckpoint = activeAllRecords.find((c) => c.checkpoint !== null);
  const latestScoped = activeAllRecords.find((c) => c.scope && c.scope !== "project");
  const missionId =
    rotateStatus.bindings?.[0]?.mission ??
    latestCheckpoint?.scope ??
    latestScoped?.scope ??
    project ??
    "sem-missao";

  const scopedRecords = activeAllRecords.filter((c) => c.scope === missionId);
  const linkedProofRevs = new Set(
    scopedRecords.map((c) => c.checkpoint?.proof).filter(Boolean)
  );
  const stageRecords = scopedRecords.filter(
    (c) => c.kind !== "decision" && (c.kind !== "test" || !linkedProofRevs.has(c.revision))
  );
  const stagesOrdered = [...stageRecords].sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : 0;
    const tb = b.at ? Date.parse(b.at) : 0;
    return ta - tb || a.id.localeCompare(b.id);
  });

  const mandalaStages = stagesOrdered.map((s) => ({
    id: s.id,
    title: s.title,
    closed: isStageDone(s),
    proofPass: s.proofStatus === "pass",
  }));

  const closedCount = mandalaStages.filter((s) => s.closed).length;
  const passCount = mandalaStages.filter((s) => s.proofPass).length;
  const weights = {
    norte: north.projectNorth ? 0.92 : north.userQuote ? 0.68 : 0.25,
    ponte: allDecisions.length ? Math.min(0.92, 0.38 + allDecisions.length * 0.03) : 0.25,
    taste: userSintonia ? 0.56 : 0.25,
    sintonia: projectSintonia ? 0.94 : userSintonia ? 0.72 : 0.25,
    trabalho: mandalaStages.length
      ? Math.min(0.95, 0.32 + (closedCount / mandalaStages.length) * 0.48 + (passCount > 0 ? 0.12 : 0))
      : 0.28,
  };

  const mandala = generateMandalaGeometry({
    missionId,
    stages: mandalaStages,
    weights,
  });

  const activeStage = stagesOrdered.findLast((s) => !isStageDone(s)) ??
    stagesOrdered.at(-1) ??
    null;

  const latestProofRec = activeAllRecords.find((c) => c.proofStatus === "pass" || c.kind === "test") ?? null;
  const latestProofText = latestProofRec
    ? `${latestProofRec.title} (${t(latestProofRec.proofStatus === "pass" ? "work.proof.proven" : latestProofRec.proofStatus === "fail" ? "work.proof.failed" : "work.proof.missing")}) · ${latestProofRec.timeLabel}`
    : t("work.proof.noneRecorded");
  const stageLabel = activeStage?.id ?? rotateStatus.bindings?.[0]?.stage ?? t("work.stage.none");

  for (const agent of agents) {
    if (agent.client !== "antigravity") continue;
    agent.stage = stageLabel;
    agent.lastProof = latestProofText;
  }

  // 6. Falado e não feito (idade real da origem; "pede você" primeiro, depois mais antigo; agrupado por projeto)
  const promiseOrigins = raw?.promiseOrigins ?? {};
  const currentProjectKey = project ? canonicalProjectKey(project) : "";
  const sortedPromises = [...promises]
    .map((p) => {
      const hlMatch = `${p?.detail ?? ""} ${p?.title ?? ""}`.match(/headlight-([0-9a-f]{8})/i);
      const originMeta = hlMatch ? promiseOrigins[hlMatch[1].toLowerCase()] ?? null : null;
      // originAt stays null unless the real origin is known; age falls back to the record time.
      const originAt = p.originAt || p.sessionAt || originMeta?.at || null;
      const refAt = originAt || p.at || null;
      const originMs = refAt ? Date.parse(refAt) : NaN;
      const ageDays = Number.isFinite(originMs)
        ? diffCalendarDays(originMs, now, timeZone)
        : (Number.isFinite(p.ageDays) ? p.ageDays : 0);
      const originDateLabel = Number.isFinite(originMs) ? formatShortDate(originMs, timeZone) : "";
      const originLabel = originDateLabel ? `${originDateLabel} · ${ageDays} d` : `${ageDays} d`;
      const by = p.by ?? "agent";
      const title = sanitizeText(p.title);
      const asksHuman = promiseAsksHuman({ by, title });
      const actorLabelKey = by === "user" ? "work.promise.you" : asksHuman ? "work.promise.asksYou" : "work.promise.agent";
      const originCwd = originMeta?.cwd ?? p.originCwd ?? null;
      const resolvedProject = inferPromiseProject(p, { currentProject: project, originCwd });
      const { verb, rest } = extractPromiseVerb(title);
      return {
        id: p.id,
        title,
        verb,
        rest,
        ageDays,
        at: p.at ?? null,
        originAt,
        originDateLabel,
        originLabel,
        originMs: Number.isFinite(originMs) ? originMs : Number.MAX_SAFE_INTEGER,
        originCwd,
        project: resolvedProject,
        isCurrentProject: Boolean(currentProjectKey && canonicalProjectKey(resolvedProject) === currentProjectKey),
        by,
        asksHuman,
        actorLabelKey,
        actorLabel: t(actorLabelKey),
        quote: p.quote ? sanitizeText(p.quote) : "",
      };
    })
    .sort(
      (a, b) =>
        (a.asksHuman === b.asksHuman ? 0 : a.asksHuman ? -1 : 1) ||
        a.originMs - b.originMs ||
        a.id.localeCompare(b.id)
    );

  const promiseGroupMap = new Map();
  for (const item of sortedPromises) {
    const key = item.project || "geral";
    if (!promiseGroupMap.has(key)) promiseGroupMap.set(key, []);
    promiseGroupMap.get(key).push(item);
  }
  const promiseGroups = [...promiseGroupMap.entries()]
    .map(([proj, items]) => {
      const isCurrent = Boolean(currentProjectKey && canonicalProjectKey(proj) === currentProjectKey);
      const hasHuman = items.some((it) => it.asksHuman);
      const oldestItem = items.reduce((best, cur) => (cur.originMs < best.originMs ? cur : best), items[0]);
      return {
        project: proj,
        label: isCurrent ? proj : formatPromiseGroupLabel(proj),
        isCurrent,
        hasHuman,
        count: items.length,
        oldestMs: oldestItem.originMs,
        oldestLabel: oldestItem.originLabel,
        items: items.map(({ originMs: _omit, ...rest }) => rest),
      };
    })
    .sort(
      (a, b) =>
        (a.isCurrent === b.isCurrent ? 0 : a.isCurrent ? -1 : 1) ||
        (a.hasHuman === b.hasHuman ? 0 : a.hasHuman ? -1 : 1) ||
        a.oldestMs - b.oldestMs ||
        a.project.localeCompare(b.project)
    )
    .map(({ oldestMs: _omit, ...group }) => group);

  const publicPromises = sortedPromises.map(({ originMs: _omit, ...rest }) => rest);
  const currentProjectPromises = publicPromises.filter((p) => p.isCurrentProject);

  // 7. Contexto e cota
  const claudeMeters = buildQuotaMeters({
    client: "claude",
    label: "Claude",
    quotaObj: raw?.quotas?.claude,
    quotaEntriesFn,
    windowLabelFn,
    resetLabelFn,
    now,
    timeZone,
  });
  const agyObservedMs = raw?.agyQuota?.observedAtMs ?? now;
  let agyQuotaInput = null;
  if (raw?.agyQuota?.raw) {
    if (typeof raw.agyQuota.raw === "string") {
      try {
        agyQuotaInput = JSON.parse(raw.agyQuota.raw);
      } catch {
        agyQuotaInput = null;
      }
    } else {
      agyQuotaInput = raw.agyQuota.raw;
    }
  } else if (raw?.agyQuota && !raw.agyQuota.error && raw.agyQuota.response) {
    agyQuotaInput = raw.agyQuota;
  }
  const liveAgyGroups = agyQuotaInput ? parseAgyAllQuotaGroups(agyQuotaInput, agyObservedMs) : null;
  const liveGemObj = agyGroupToQuotaObj(liveAgyGroups?.gemini, "gemini");
  const live3pObj = agyGroupToQuotaObj(liveAgyGroups?.thirdParty, "third_party");
  const gemFallbackObj = liveGemObj ?? raw?.quotas?.antigravity;

  let agyMeters = [];
  if (gemFallbackObj && quotaEntriesFn(gemFallbackObj).length > 0) {
    agyMeters.push(
      ...buildQuotaMeters({
        client: "antigravity",
        label: "Gemini (Antigravity)",
        quotaObj: gemFallbackObj,
        quotaEntriesFn,
        windowLabelFn,
        resetLabelFn,
        sourcePrefix: liveGemObj ? "agy quota" : undefined,
        now,
        timeZone,
      })
    );
  }
  if (live3pObj && quotaEntriesFn(live3pObj).length > 0) {
    agyMeters.push(
      ...buildQuotaMeters({
        client: "antigravity",
        label: "Claude/GPT (Antigravity)",
        quotaObj: live3pObj,
        quotaEntriesFn,
        windowLabelFn,
        resetLabelFn,
        sourcePrefix: "agy quota",
        now,
        timeZone,
      })
    );
  }
  if (!agyMeters.length) {
    agyMeters = buildQuotaMeters({
      client: "antigravity",
      label: "Gemini (Antigravity)",
      quotaObj: null,
      quotaEntriesFn,
      windowLabelFn,
      resetLabelFn,
      now,
      timeZone,
    });
  }
  const liveCodexQuota = codex.quota;
  const codexQuotaMeters = buildQuotaMeters({
    client: "codex",
    label: "Codex",
    quotaObj: liveCodexQuota ?? raw?.quotas?.codex,
    quotaEntriesFn,
    windowLabelFn,
    resetLabelFn,
    sourcePrefix: liveCodexQuota ? "Codex · token_count" : undefined,
    now,
    timeZone,
  });
  if (liveCodexQuota && codexQuotaMeters.some((meter) => meter.usedPercent !== null)) {
    const windows = [
      ["five_hour", t("quota.fiveHourUsed")],
      ["seven_day", t("quota.weekUsed")],
    ];
    for (const [window, label] of windows) {
      if (codexQuotaMeters.some((meter) => meter.window === window)) continue;
      codexQuotaMeters.push({
        id: `codex-${window}`,
        client: "codex",
        window,
        label: `Codex · ${label}`,
        usedPercent: null,
        resetLabel: "",
        observedAt: null,
        source: t("common.noReading"),
      });
    }
    codexQuotaMeters.sort((a, b) => a.window.localeCompare(b.window));
  }

  const gastos = buildGastosSection(raw, { now, timeZone });
  const gastosContext = gastos.context;

  const ONE_HOUR_MS = 60 * 60 * 1000;
  const quotaAlerts = [];
  for (const m of [...claudeMeters, ...agyMeters, ...codexQuotaMeters]) {
    if (Number.isFinite(m.usedPercent) && m.usedPercent > getQuotaAlertPercent()) {
      quotaAlerts.push({
        id: m.id,
        label: m.label,
        valueText: `${m.usedPercent}%`,
        reason: "hot",
        detail: m.resetLabel || "",
        source: m.source,
        clock: m.observedClock || "",
      });
    } else if (m.observedAt) {
      const obsMs = Date.parse(m.observedAt);
      if (Number.isFinite(obsMs) && now - obsMs > ONE_HOUR_MS) {
        quotaAlerts.push({
          id: m.id,
          label: m.label,
          valueText: t("common.noReadingOver1h"),
          reason: "stale",
          detail: m.observedClock ? t("common.lastAt", { clock: m.observedClock }) : "",
          source: m.source,
          clock: m.observedClock || "",
        });
      }
    }
  }
  if (gastosContext?.available) {
    const ctxMs = gastosContext.at ? Date.parse(gastosContext.at) : NaN;
    if (Number.isFinite(gastosContext.usedPercent) && gastosContext.usedPercent > getQuotaAlertPercent()) {
      quotaAlerts.push({
        id: "session-context",
        label: t("quota.sessionContext"),
        valueText: `${gastosContext.usedPercent}%`,
        reason: "hot",
        detail: `${Math.round(gastosContext.inputTokens / 1000)}k tok`,
        source: gastosContext.source || "usage report",
        clock: gastosContext.timeLabel || "",
      });
    } else if (Number.isFinite(ctxMs) && now - ctxMs > ONE_HOUR_MS) {
      quotaAlerts.push({
        id: "session-context",
        label: t("quota.sessionContext"),
        valueText: t("common.noReadingOver1h"),
        reason: "stale",
        detail: t("common.lastAt", { clock: gastosContext.timeLabel }),
        source: gastosContext.source || "usage report",
        clock: gastosContext.timeLabel || "",
      });
    }
  }

  const hotQuotaAlerts = quotaAlerts.filter((a) => a.reason === "hot");
  const staleQuotaAlerts = quotaAlerts.filter((a) => a.reason === "stale");
  for (const agent of agents) {
    if (agent?.isStaleIdle) {
      resolvedHistory.push({
        id: `session-${agent.sessionKey || agent.client}`,
        kind: "session",
        state: "idle",
        scope: agent.project || project || "geral",
        title: `${agent.name}${agent.task ? ` · ${agent.task}` : ""}`,
        detail: agent.stateText || "",
        at: agent.at,
        timeLabel: agent.clock || "",
        source: agent.source || "sessões locais",
        proofStatus: "neutral",
        historyType: "session",
        resolvedReason: "sessão idle > 2 h",
      });
    }
  }

  const rawInbox = Array.isArray(raw?.inbox?.items) ? raw.inbox.items : Array.isArray(raw?.inbox) ? raw.inbox : [];
  const inbox = rawInbox.map((item) => {
    const createdAt = item.createdAt ?? item.at ?? null;
    const target = sanitizeText(item.open ?? "");
    const openKind = item.openKind ?? "";
    const id = sanitizeText(item.id ?? "");
    return {
      id,
      project: sanitizeText(item.project || project || "geral"),
      title: sanitizeText(item.title ?? ""),
      kind: item.kind ?? "review",
      open: target,
      openKind,
      from: sanitizeText(item.from ?? ""),
      createdAt,
      age: item.age ?? "",
      timeLabel: createdAt ? formatClock(createdAt, now, timeZone) : "sem horário",
      command: openKind === "command" ? target : id ? `pathos inbox open ${id}` : "",
    };
  });

  resolvedHistory.sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : 0;
    const tb = b.at ? Date.parse(b.at) : 0;
    return tb - ta || a.id.localeCompare(b.id);
  });

  const hasSignal =
    decisionsPending.length > 0 || failures.length > 0 || inbox.length > 0 || hotQuotaAlerts.length > 0;

  const generatedAt = new Date(now).toISOString();
  return {
    schema: "pathos-panorama-v1",
    generatedAt,
    agentsGeneratedAt: generatedAt,
    clockLabel: formatClock(now, now, timeZone),
    project: project ?? "sem projeto",
    enrolled: Boolean(project),
    hasSignal,
    north,
    decisionsPending,
    failures,
    inbox,
    needs: {
      total: inbox.length,
      items: inbox,
    },
    hotQuotaAlerts,
    staleQuotaAlerts,
    agents,
    claudeSessionRows,
    codexSessionRows,
    sessionStates,
    changes,
    resolvedHistory,
    mission: {
      id: missionId,
      sealed: mandala.sealed,
      activeStageId: activeStage?.id ?? null,
      activeStageTitle: activeStage?.title ?? null,
      fingerprint: mandala.fingerprint,
      stages: mandala.stageRings,
      mandala,
    },
    promises: {
      total: publicPromises.length,
      currentProjectCount: currentProjectPromises.length,
      currentProjectTop: currentProjectPromises[0] ?? null,
      top3: publicPromises.slice(0, 3),
      items: publicPromises,
      groups: promiseGroups,
    },
    quotas: {
      claude: claudeMeters,
      antigravity: agyMeters,
      codex: codexQuotaMeters,
    },
    quotaAlerts,
    decisionsAll: allDecisions
      .filter((d) => d.state !== "superseded" && d.state !== "rejected" && d.state !== "proposed")
      .map((d) => ({
        id: d.id,
        project: d.project,
        scope: d.scope,
        title: sanitizeText(d.title),
        detail: sanitizeText(d.detail),
        origin: d.origin,
        state: d.state,
        at: d.at,
        dateLabel: formatShortDate(d.at, timeZone),
        _isCurrent: Boolean(currentProjectKey && canonicalProjectKey(d.project) === currentProjectKey),
        _atMs: d.at ? Date.parse(d.at) : 0,
      }))
      .sort(
        (a, b) =>
          (a._isCurrent === b._isCurrent ? 0 : a._isCurrent ? -1 : 1) ||
          b._atMs - a._atMs ||
          a.id.localeCompare(b.id)
      )
      .map(({ _isCurrent, _atMs, ...rest }) => rest),
    sintonia: {
      user: userSintonia,
      project: projectSintonia,
    },
    ethos: {
      items: readEthosFichas({
        projectsRoot: options.projectsRoot,
        configPath: options.configPath,
        env: options.env,
        appDataDir: options.appDataDir,
        repoDir: options.cwd,
        currentProject: project,
        // The .agent/FICHA-AGENTE-*.md scan only runs when a projects root is configured
        // (option, PANORAMA_PROJECTS_ROOT or config.json); otherwise the catalog is the only source.
        // TODO(integração A): ligar o projectsRoot do panorama-config.mjs aqui.
        scanFiles: Boolean(
          options.projectsRoot ||
          options.configPath ||
          (options.env ?? process.env)?.PANORAMA_PROJECTS_ROOT
        ),
        catalogFichas: Array.isArray(raw.ethosCatalog)
          ? raw.ethosCatalog
          : Array.isArray(raw?.fichas?.fichas) ? raw.fichas.fichas : Array.isArray(raw?.fichas) ? raw.fichas : null,
      }),
    },
    gastos,
  };
}

/**
 * Leitura leve e rápida (< 100 ms) exclusivamente do estado vivo dos agentes
 * (Claude, Antigravity e Codex), sem chamar CLI do PATHOS nem sondar cotas/gastos.
 */
export function readLiveAgents(options = {}) {
  const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const timeZone = options.timeZone ?? DEFAULT_TIMEZONE;
  const missionCtx = options.missionContext ?? {};

  const claudeProbe =
    options.claudeProbe ??
    readClaudeSessions({ root: options.claudeProjectsRoot, now });
  const codexProbe =
    options.codexProbe ??
    readCodexSessions({
      root: options.codexSessionsRoot,
      sessionIndexPath: options.codexSessionIndexPath,
      now,
    });
  const agyProbe =
    options.agyProbe ??
    (readAgyFastState ?? agyFastUnavailable)({
      ledgerPath: options.agyLedgerPath,
      agyHome: options.agyHome,
      env: options.env,
      homeDir: options.homeDir,
    });

  const pendingClients = new Set(missionCtx.pendingClients ?? []);
  const project = missionCtx.project ?? null;
  const snapshot = buildAgentsSnapshot({
    claudeProbe,
    codexProbe,
    agyProbe,
    pendingClients,
    project,
    cwd,
    stageLabel: missionCtx.stageLabel ?? null,
    latestProofText: missionCtx.latestProofText ?? null,
    now,
    timeZone,
  });

  const generatedAt = new Date(now).toISOString();
  return {
    schema: "pathos-agents-v1",
    generatedAt,
    agentsGeneratedAt: generatedAt,
    clockLabel: formatClock(now, now, timeZone),
    project: project ?? "sem projeto",
    ...snapshot,
  };
}

/**
 * Reads the sources every project shares (strictly read-only): agent sessions,
 * quotas, inbox, the user sintonia card, Antigravity and the Gastos probe.
 * Read once per cycle, however many project slices are built from it.
 */
export async function readSharedProbes(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const binDir = options.binDir ?? DEFAULT_PATHOS_BIN;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const mods = options.modules ?? (await loadPathosModules(binDir));
  // Started first: the Antigravity quota runs in a child process while the
  // synchronous reads below (and the caller's project slice) proceed.
  const agyPending = Promise.all([
    options.agyProbe !== undefined
      ? Promise.resolve(options.agyProbe)
      : options.useLegacyAgyCli || !readAgyFastState
        ? probeAntigravity({
            pathosCli: mods.pathosCli,
            cwd,
            timeoutMs: options.agyTimeoutMs ?? AGY_TIMEOUT_MS,
            runAgyFn: mods.runAgy,
          })
        : Promise.resolve(
            readAgyFastState({
              ledgerPath: options.agyLedgerPath,
              agyHome: options.agyHome,
              env: options.env,
              homeDir: options.homeDir,
            })
          ),
    options.agyQuota ?? probeAntigravityQuota({
      pathosCli: mods.pathosCli,
      cwd,
      timeoutMs: options.agyQuotaTimeoutMs ?? AGY_QUOTA_TIMEOUT_MS,
      runAgyFn: mods.runAgy,
    }),
  ]);

  const claudeProbe = options.claudeProbe ?? readClaudeSessions({ root: options.claudeProjectsRoot, now });
  const codexProbe = options.codexProbe ?? readCodexSessions({
    root: options.codexSessionsRoot,
    sessionIndexPath: options.codexSessionIndexPath,
    now,
  });

  let userSintoniaText = "";
  try {
    userSintoniaText = mods.runMemory({ _: ["memory", "sintonia", "show"], user: true }, cwd) ?? "";
  } catch {
    userSintoniaText = "";
  }
  const inboxList = (() => {
    try {
      return mods.listInbox ? mods.listInbox({ all: false, now }) : { items: [] };
    } catch {
      return { items: [] };
    }
  })();

  let headlightError = "";
  try {
    headlightError = mods.headlightErrorNotice();
  } catch {
    headlightError = "";
  }

  const quotas = {
    claude: (() => { try { return mods.loadQuota("claude", now); } catch { return undefined; } })(),
    antigravity: undefined,
    codex: (() => { try { return mods.loadQuota("codex", now); } catch { return undefined; } })(),
  };

  const [agyProbe, agyQuota] = await agyPending;

  const gastosProbe =
    options.gastosProbe ??
    (options.awaitGastos
      ? await refreshGastosProbe({
          cwd,
          pathosCli: options.pathosCli ?? mods?.pathosCli,
          headlightBudgetFn: mods.headlightBudget,
          headlightCostFn: mods.headlightCost,
          now,
          timeZone: options.timeZone ?? DEFAULT_TIMEZONE,
        })
      : getGastosProbe({
          refresh: options.gastosRefresh,
          cwd,
          pathosCli: options.pathosCli ?? mods?.pathosCli,
          headlightBudgetFn: mods.headlightBudget,
          headlightCostFn: mods.headlightCost,
          now,
          timeZone: options.timeZone ?? DEFAULT_TIMEZONE,
        }));

  return {
    mods,
    now,
    claudeProbe,
    codexProbe,
    userSintoniaText,
    inbox: inboxList,
    headlightError,
    quotas,
    agyProbe,
    agyQuota,
    gastosProbe,
  };
}

/**
 * Builds one project's model from the shared probes. With a slug every catalog
 * read names the project, so none of them asks git where the folder belongs.
 * A null slug keeps the cwd lookup (used for the folder's own project).
 */
export async function readProjectSlice(slug, sharedOrPending, options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const mods = options.modules ?? (await sharedOrPending).mods;
  const scope = slug ? { project: slug } : {};

  const safeRun = (args, runOptions) => {
    try {
      return mods.runMemory(args, cwd, runOptions);
    } catch {
      return null;
    }
  };

  const status = options.status ?? safeRun({ _: ["memory", "status"], ...scope }) ?? { enrolled: false, project: null, records: [] };
  const decisions = safeRun({ _: ["memory", "decisions"], all: true, json: true, ...scope }) ?? { decisions: [] };
  const rotateStatus = safeRun({ _: ["memory", "rotate", "status"], ...scope }) ?? { bindings: [], pending: [] };
  const usageReport = safeRun({ _: ["usage", "report"], ...scope }) ?? [];
  const promisesJson = safeRun({ _: ["memory", "promises"], all: true, json: true, ...scope }) ?? [];
  const promiseOrigins = options.promiseOrigins ?? resolvePromiseSessionOrigins(promisesJson, {
    codexSessionsRoot: options.codexSessionsRoot,
    claudeProjectsRoot: options.claudeProjectsRoot,
  });
  const projectSintoniaText = safeRun({ _: ["memory", "sintonia", "show"], ...scope }) ?? "";
  const fichaList = safeRun({
    _: ["memory", "ficha", "list"],
    ...(status.enrolled ? scope : { all: true }),
    json: true,
  }) ?? { fichas: [] };

  const showsById = {};
  const recordIds = (status.records ?? []).map((rec) => rec.id);
  // One catalog read for every record when the memory module knows the batch;
  // an older module answers with a list (or fails), so it falls back to one read per id.
  const batch = recordIds.length && slug ? safeRun({ _: ["memory", "show"], ...scope }, { showIds: recordIds }) : null;
  const batched = batch && !Array.isArray(batch) && typeof batch === "object";
  for (const id of recordIds) {
    const shown = batched ? batch[id] : safeRun({ _: ["memory", "show", id], ...scope });
    if (Array.isArray(shown)) showsById[id] = shown;
  }

  const ethosCatalog =
    options.ethosCatalog !== undefined
      ? options.ethosCatalog
      : Array.isArray(fichaList?.fichas) ? fichaList.fichas : null;

  // The catalog reads above are synchronous; the shared probes may still be
  // finishing their child processes, so they are awaited only here.
  const shared = await sharedOrPending;
  const now = shared.now;
  return buildModel(
    {
      status,
      decisions,
      showsById,
      rotateStatus,
      usageReport,
      promises: promisesJson,
      promiseOrigins,
      userSintoniaText: shared.userSintoniaText,
      projectSintoniaText,
      fichas: fichaList,
      inbox: shared.inbox,
      headlightError: shared.headlightError,
      quotas: shared.quotas,
      agyProbe: shared.agyProbe,
      agyQuota: shared.agyQuota,
      claudeProbe: shared.claudeProbe,
      codexProbe: shared.codexProbe,
      gastosProbe: shared.gastosProbe,
      ethosCatalog,
    },
    {
      now,
      cwd,
      timeZone: options.timeZone ?? DEFAULT_TIMEZONE,
      projectsRoot: options.projectsRoot,
      configPath: options.configPath,
      env: options.env,
      quotaEntries: mods.quotaEntries,
      windowLabel: mods.windowLabel,
      resetLabel: mods.resetLabel,
    }
  );
}

/**
 * Reads live PATHOS sources (strictly read-only) and returns the assembled model
 * for the cwd's project: the shared probes plus that project's slice. The cwd is
 * resolved to a project once; every later catalog read names the slug.
 */
export async function readLiveModel(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const binDir = options.binDir ?? DEFAULT_PATHOS_BIN;
  const modules = options.modules ?? (await loadPathosModules(binDir));
  const sharedPending = readSharedProbes({ ...options, cwd, modules });
  let status = null;
  try {
    status = modules.runMemory({ _: ["memory", "status"] }, cwd);
  } catch {
    status = null;
  }
  const slug = status && status.enrolled !== false && typeof status.project === "string" ? status.project : null;
  return readProjectSlice(slug, sharedPending, { ...options, cwd, modules, ...(status ? { status } : {}) });
}
