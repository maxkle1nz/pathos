/**
 * PATHOS PANORAMA — Read-only live data model.
 *
 * Reads real PATHOS sources and local session tails without inventing metrics:
 * missing fields or stopped sources become unknown state or "sem leitura".
 */

import { execFile } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { runAgy } from "./agy-bridge.mjs";
import { listInbox } from "./inbox.mjs";
import { promisesNotice, runMemory } from "./memory.mjs";
import { headlightErrorNotice } from "./memory-headlight.mjs";
import { readClaudeSessions } from "./panorama-claude.mjs";
import { readCodexSessions } from "./panorama-codex.mjs";
import { generateMandalaGeometry } from "./panorama-mandala.mjs";
import { loadQuota, quotaEntries, resetLabel, windowLabel } from "./usage-quota.mjs";

const execFileAsync = promisify(execFile);

export const DEFAULT_PATHOS_BIN = fileURLToPath(new URL(".", import.meta.url));
export const DEFAULT_PATHOS_CLI = fileURLToPath(new URL("./pathos.mjs", import.meta.url));
export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
export const SINTONIA_MAX_BYTES = 1400;
export const AUTOCOMPACT_TOKENS = 280000;

const WORKING_WINDOW_MS = 5 * 60 * 1000;
const IDLE_WINDOW_MS = 60 * 60 * 1000;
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
  const date = new Date(ms);
  const hhmm = date.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  });
  const nowDay = new Date(now).toLocaleDateString("pt-BR", { timeZone });
  const targetDay = date.toLocaleDateString("pt-BR", { timeZone });
  if (nowDay === targetDay) return hhmm;
  const dayMonth = date.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
  });
  return `${dayMonth} ${hhmm}`;
}

export function formatRelativeAge(isoOrMs, now = Date.now(), timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.round((now - ms) / 1000));
  if (diffSec < 60) return `há ${diffSec} s`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  return formatClock(ms, now, timeZone);
}

export function formatShortDate(isoOrMs, timeZone = DEFAULT_TIMEZONE) {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
  });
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

function extractLiteralQuote(title = "", detail = "") {
  const combined = `${title} ${detail}`.replace(/\s+/g, " ").trim();
  const singleMatch = combined.match(/'([^']{8,})'/);
  if (singleMatch) return sanitizeText(singleMatch[1]);
  const doubleMatch = combined.match(/"([^"]{8,})"/);
  if (doubleMatch) return sanitizeText(doubleMatch[1]);
  return sanitizeText(combined);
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

function buildTranscriptAgentRow(session, {
  client,
  clientLabel,
  source,
  failed,
  hasPendingRotation,
  now,
  timeZone,
  formatModel,
}) {
  const state = hasPendingRotation ? "waiting_human" : session?.state ?? (failed ? "unknown" : "idle");
  const clock = session ? formatClock(session.at, now, timeZone) : "sem leitura";
  const timeLabel = state === "working" ? formatRelativeAge(session.at, now, timeZone) : clock;
  const rawModel = sanitizeText(session?.model) || null;
  const model = rawModel && formatModel ? formatModel(rawModel, rawModel) : rawModel;
  const project = sanitizeText(session?.project) || null;
  const task = project || (hasPendingRotation ? "rotação pendente" : session ? "sessão local" : failed ? "falha ao ler sessões" : "sem sessão recente");
  const stateText = state === "working" ? `trabalhando ${timeLabel}`
    : state === "waiting_human" ? "aguardando decisão humana"
    : state === "unknown" ? "estado desconhecido"
    : session ? `terminou ${clock}` : "ocioso";
  const sessionId = typeof session?.id === "string" && session.id ? session.id : null;
  return {
    client,
    clientLabel,
    sessionId,
    sessionKey: sessionId ? `${client}:${sessionId}` : client,
    name: model ? `${clientLabel} · ${model}` : clientLabel,
    state,
    stateText,
    model,
    project,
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
      name: "Antigravity",
      state: hasPendingRotation ? "waiting_human" : "unknown",
      model: null,
      task: "sem conversa ativa",
      stateText: hasPendingRotation ? "aguardando decisão humana" : "estado desconhecido",
      detail: `estado desconhecido · sonda agy ${agyProbe?.error ?? "indisponível"}`,
      source: "pathos agent status/ledger",
      at: null,
      clock: "sem leitura",
      timeLabel: "sem leitura",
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
  const workingAge = Number.isFinite(refMs) ? formatRelativeAge(refMs, now, timeZone) : "agora";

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
  let stateText;
  if (state === "working") {
    detail = title || "agente em execução";
    stateText = workingAge === "agora" ? "trabalhando agora" : `trabalhando ${workingAge}`;
  } else if (state === "idle") {
    stateText = timeStr ? `terminou ${timeStr}` : "terminou";
    if (timeStr) {
      detail = title ? `terminou ${timeStr} · ${title}` : `terminou ${timeStr}`;
    } else {
      detail = title ? `terminou · ${title}` : "terminou";
    }
  } else if (state === "waiting_human") {
    stateText = timeStr ? `aguardando decisão humana desde ${timeStr}` : "aguardando decisão humana";
    detail = stateText;
  } else {
    stateText = timeStr ? `estado desconhecido desde ${timeStr}` : "estado desconhecido";
    detail = timeStr
      ? `estado desconhecido desde ${timeStr} · ${classified.reason}`
      : `estado desconhecido · ${classified.reason}`;
  }

  const sourceParts = [];
  if (status) sourceParts.push("agy status");
  if (chosen) sourceParts.push("ledger");
  if (show) sourceParts.push("show");
  if (transcriptMeta?.at) sourceParts.push("transcript");

  const conversationId = typeof chosen?.conversationId === "string" && chosen.conversationId
    ? chosen.conversationId
    : null;

  return {
    client: "antigravity",
    clientLabel: "Antigravity",
    sessionId: conversationId,
    sessionKey: conversationId ? `antigravity:${conversationId}` : "antigravity",
    name: model ? `Antigravity · ${model}` : "Antigravity",
    state,
    model,
    task: title || "sem conversa ativa",
    stateText,
    detail,
    source: sourceParts.join(" + ") || "pathos agent",
    at: refIso,
    clock: timeStr || "sem leitura",
    timeLabel: state === "working" ? workingAge : timeStr || "sem leitura",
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

  let text = baseToken;
  let adj = "usada";
  if (baseToken === "sem") {
    text = "semana";
    adj = "usada";
  } else {
    const hMatch = baseToken.match(/^(\d+)h$/i);
    const dMatch = baseToken.match(/^(\d+)d$/i);
    if (hMatch) {
      const n = Number(hMatch[1]);
      text = `${n} h`;
      adj = n === 1 ? "usada" : "usadas";
    } else if (dMatch) {
      const n = Number(dMatch[1]);
      text = n === 1 ? "1 dia" : `${n} dias`;
      adj = n === 1 ? "usado" : "usados";
    }
  }
  return scope ? `${text} (${scope}) ${adj}` : `${text} ${adj}`;
}

function buildQuotaMeters({ client, label, quotaObj, quotaEntriesFn, windowLabelFn, resetLabelFn, sourcePrefix, now, timeZone }) {
  const entries = quotaObj ? quotaEntriesFn(quotaObj) : [];
  if (!entries.length) {
    return [
      {
        id: `${client}-sem-leitura`,
        client,
        label: `${label} · cota`,
        usedPercent: null,
        resetLabel: "",
        observedAt: null,
        source: "sem leitura",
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
      : `cota PATHOS (${client})`;
    return {
      id: `${client}-${name}`,
      client,
      window: name,
      label: `${label} · ${formatQuotaWindowUsed(entry, name, windowLabelFn, client)}`,
      usedPercent: used,
      resetLabel: reset ? `renova ${reset}` : "",
      observedAt: Number.isFinite(obsMs) ? new Date(obsMs).toISOString() : null,
      observedClock: obsClock,
      source,
    };
  });
}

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

/**
 * Pure model builder from already-read PATHOS sources (testable with fixtures).
 */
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
  const userNorthDecision =
    allDecisions.find((d) => d.project === "user" && d.id === "norte-confianca") ??
    allDecisions.find((d) => d.project === "user" && String(d.id).startsWith("norte-")) ??
    null;
  const projectNorthDecision =
    allDecisions.find(
      (d) =>
        d.project !== "user" &&
        (d.id === "norte" || String(d.id).startsWith("norte-") || d.scope === "norte")
    ) ?? null;

  const userSintonia = parseSintoniaText(raw?.userSintoniaText);
  const projectSintonia = parseSintoniaText(raw?.projectSintoniaText);

  const north = {
    userQuote: userNorthDecision
      ? extractLiteralQuote(userNorthDecision.title, userNorthDecision.detail)
      : null,
    userConfirmedAt: userNorthDecision ? formatShortDate(userNorthDecision.at, timeZone) : null,
    userDecisionId: userNorthDecision?.id ?? null,
    projectNorth: projectNorthDecision
      ? extractLiteralQuote(projectNorthDecision.title, projectNorthDecision.detail)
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

  const changes = [];
  for (const item of enrichedById.values()) {
    if (item.ficha) continue;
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
    } else if (item.kind === "decision") {
      proofStatus = item.state === "proposed" ? "open" : "neutral";
    }

    const sourceParts = [
      item.origin,
      item.build || null,
      item.environment || null,
      item.evidence?.label || null,
    ].filter(Boolean);

    changes.push({
      id: item.id,
      kind: item.kind,
      state: item.state,
      scope: item.scope,
      title: sanitizeText(item.title),
      detail: sanitizeText(item.detail),
      revision: item.revision,
      shortRev: item.revision ? item.revision.slice(0, 8) : "",
      at: item.at,
      timeLabel: item.at ? formatClock(item.at, now, timeZone) : "sem horário",
      source: sanitizeText(sourceParts.join(" · ")) || "memory status",
      evidence: item.evidence ?? { label: "", status: "unavailable" },
      checkpoint: item.checkpoint ?? null,
      conflict: item.conflict,
      stageClosed: item.stageClosed,
      proofStatus,
    });
  }

  changes.sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : 0;
    const tb = b.at ? Date.parse(b.at) : 0;
    return tb - ta || a.id.localeCompare(b.id);
  });

  // 3. Pending human decisions and active failures
  const decisionsPending = [];
  for (const d of allDecisions) {
    if (d.state === "proposed") {
      decisionsPending.push({
        id: d.id,
        title: sanitizeText(d.title),
        detail: sanitizeText(d.detail),
        at: d.at,
        timeLabel: d.at ? formatClock(d.at, now, timeZone) : "sem horário",
        source: `decisão proposta (${d.origin ?? "pathos"})`,
        kind: "proposed-decision",
      });
    }
  }
  for (const ch of changes) {
    if (ch.conflict) {
      decisionsPending.push({
        id: `conflict-${ch.id}`,
        title: `Conflito de revisões em "${ch.id}": escolha qual manter`,
        detail: ch.title,
        at: ch.at,
        timeLabel: ch.timeLabel,
        source: "memory status · conflito",
        command: `pathos memory resolve ${ch.id} --keep <revisao> --origin <cliente>`,
        kind: "conflict",
      });
    }
  }
  for (const req of rotateStatus.pending ?? []) {
    decisionsPending.push({
      id: `rotate-${req.seq}`,
      title: `Rotação pendente para ${req.client}: ${req.mission} / ${req.stage}`,
      detail: `Motivo: ${req.reason}`,
      at: req.at,
      timeLabel: req.at ? formatClock(req.at, now, timeZone) : "sem horário",
      source: `autoclear (${req.client})`,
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
  const claude = raw?.claudeProbe ?? { sessions: [], failed: true };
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

  const codex = raw?.codexProbe ?? { sessions: [], failed: true };
  const codexSessions = Array.isArray(codex.sessions) ? codex.sessions : [];
  const activeCodex = codexSessions.filter((session) => session.state === "working").slice(0, 3);
  const codexRowOptions = {
    client: "codex",
    clientLabel: "Codex",
    source: "sessões locais do Codex",
    failed: Boolean(codex.failed),
    now,
    timeZone,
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
    agyProbe: raw?.agyProbe,
    now,
    timeZone,
    hasPendingRotation: pendingClients.has("antigravity"),
  });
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

  // 5. Active mission and mandala (one ring per stage in the same scope)
  const latestCheckpoint = changes.find((c) => c.checkpoint !== null);
  const latestScoped = changes.find((c) => c.scope && c.scope !== "project");
  const missionId =
    rotateStatus.bindings?.[0]?.mission ??
    latestCheckpoint?.scope ??
    latestScoped?.scope ??
    project ??
    "sem-missao";

  const scopedRecords = changes.filter((c) => c.scope === missionId);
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

  const activeStage = stagesOrdered.find((s) => !isStageDone(s)) ??
    stagesOrdered.at(-1) ??
    null;

  const latestProofRec = changes.find((c) => c.proofStatus === "pass" || c.kind === "test") ?? null;
  const latestProofText = latestProofRec
    ? `${latestProofRec.title} (${latestProofRec.proofStatus === "pass" ? "provada" : latestProofRec.proofStatus === "fail" ? "falhou" : "sem prova"}) · ${latestProofRec.timeLabel}`
    : "sem prova registrada";
  const stageLabel = activeStage?.id ?? rotateStatus.bindings?.[0]?.stage ?? "sem etapa";

  for (const agent of agents) {
    if (agent.client !== "antigravity") continue;
    agent.stage = stageLabel;
    agent.lastProof = latestProofText;
  }

  // 6. Open promises
  const PROMISE_DAY_MS = 24 * 60 * 60 * 1000;
  const sortedPromises = [...promises]
    .map((p) => {
      const originAt = typeof p.originAt === "string" && Number.isFinite(Date.parse(p.originAt)) ? p.originAt : null;
      const at = p.at ?? null;
      const refAt = originAt ?? at;
      const refMs = refAt ? Date.parse(refAt) : NaN;
      const computedAge = Number.isFinite(refMs) ? Math.max(0, Math.floor((now - refMs) / PROMISE_DAY_MS)) : 0;
      const ageDays = originAt
        ? computedAge
        : Number.isFinite(p.ageDays) ? p.ageDays : computedAge;
      return {
        id: p.id,
        title: sanitizeText(p.title),
        ageDays,
        at,
        originAt,
        project: p.project ?? project ?? "user",
        by: p.by ?? "agent",
        quote: p.quote ? sanitizeText(p.quote) : "",
      };
    })
    .sort((a, b) => (a.originAt ?? a.at ?? "").localeCompare(b.originAt ?? b.at ?? "") || a.id.localeCompare(b.id));

  // 7. Context and quotas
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
  const liveAgyQuota = raw?.agyQuota?.raw
    ? parseGeminiQuotaRaw(raw.agyQuota.raw, raw.agyQuota.observedAtMs ?? now)
    : raw?.agyQuota && !raw.agyQuota.error && raw.agyQuota.response
      ? parseGeminiQuotaRaw(raw.agyQuota, now)
      : null;
  const agyQuotaObj = liveAgyQuota ?? raw?.quotas?.antigravity;
  const agyMeters = buildQuotaMeters({
    client: "antigravity",
    label: "Gemini (Antigravity)",
    quotaObj: agyQuotaObj,
    quotaEntriesFn,
    windowLabelFn,
    resetLabelFn,
    sourcePrefix: liveAgyQuota ? "agy quota" : undefined,
    now,
    timeZone,
  });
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
      ["five_hour", "5 h usadas"],
      ["seven_day", "semana usada"],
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
        source: "sem leitura",
      });
    }
    codexQuotaMeters.sort((a, b) => a.window.localeCompare(b.window));
  }

  const sessionContext = buildSessionContext(usageEntries, now, timeZone);

  const ONE_HOUR_MS = 60 * 60 * 1000;
  const quotaAlerts = [];
  for (const m of [...claudeMeters, ...agyMeters, ...codexQuotaMeters]) {
    if (Number.isFinite(m.usedPercent) && m.usedPercent > 80) {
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
          valueText: "sem leitura há > 1 h",
          reason: "stale",
          detail: m.observedClock ? `última às ${m.observedClock}` : "",
          source: m.source,
          clock: m.observedClock || "",
        });
      }
    }
  }
  if (sessionContext.available) {
    const ctxMs = sessionContext.at ? Date.parse(sessionContext.at) : NaN;
    if (Number.isFinite(sessionContext.usedPercent) && sessionContext.usedPercent > 80) {
      quotaAlerts.push({
        id: "session-context",
        label: "Contexto desta sessão",
        valueText: `${sessionContext.usedPercent}%`,
        reason: "hot",
        detail: `${Math.round(sessionContext.inputTokens / 1000)}k tok`,
        source: sessionContext.source,
        clock: sessionContext.timeLabel || "",
      });
    } else if (Number.isFinite(ctxMs) && now - ctxMs > ONE_HOUR_MS) {
      quotaAlerts.push({
        id: "session-context",
        label: "Contexto desta sessão",
        valueText: "sem leitura há > 1 h",
        reason: "stale",
        detail: `última às ${sessionContext.timeLabel}`,
        source: sessionContext.source,
        clock: sessionContext.timeLabel || "",
      });
    }
  }

  // 8. Usage session summaries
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

  const hasSignal = decisionsPending.length > 0 || failures.length > 0 || inbox.length > 0;

  return {
    schema: "pathos-panorama-v1",
    generatedAt: new Date(now).toISOString(),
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
    agents,
    claudeSessionRows,
    codexSessionRows,
    sessionStates,
    changes,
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
      total: sortedPromises.length,
      top3: sortedPromises.slice(0, 3),
      items: sortedPromises,
    },
    quotas: {
      claude: claudeMeters,
      antigravity: agyMeters,
      codex: codexQuotaMeters,
    },
    quotaAlerts,
    sessionContext,
    usageSessions,
    decisionsAll: allDecisions.map((d) => ({
      id: d.id,
      project: d.project,
      scope: d.scope,
      title: sanitizeText(d.title),
      detail: sanitizeText(d.detail),
      origin: d.origin,
      state: d.state,
      at: d.at,
      dateLabel: formatShortDate(d.at, timeZone),
    })),
    sintonia: {
      user: userSintonia,
      project: projectSintonia,
    },
    ethos: {
      note: "Ficha do agente · sem placar acumulado (decisão de 07/12)",
      items: (Array.isArray(raw?.fichas?.fichas) ? raw.fichas.fichas : Array.isArray(raw?.fichas) ? raw.fichas : [])
        .map((f) => ({
          id: f.id ?? "",
          project: sanitizeText(f.project || project || ""),
          title: sanitizeText(f.title || ""),
          mission: sanitizeText(f.mission || ""),
          stage: sanitizeText(f.stage || ""),
          origin: sanitizeText(f.origin || ""),
          at: f.at ?? null,
          timeLabel: f.at ? formatClock(f.at, now, timeZone) : "sem horário",
          dateLabel: f.at ? formatShortDate(f.at, timeZone) : "",
          lines: (Array.isArray(f.lines) ? f.lines : []).map((line) => ({
            text: sanitizeText(typeof line === "string" ? line : line?.text ?? ""),
            verdict: line?.verdict === "right" || line?.verdict === "wrong" ? line.verdict : "",
          })),
        })),
    },
  };
}

/**
 * Reads live PATHOS sources (strictly read-only) and returns the assembled model.
 */
export async function readLiveModel(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const binDir = options.binDir ?? DEFAULT_PATHOS_BIN;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const mods = options.modules ?? (await loadPathosModules(binDir));
  const claudeProbe = options.claudeProbe ?? readClaudeSessions({ root: options.claudeProjectsRoot, now });
  const codexProbe = options.codexProbe ?? readCodexSessions({ root: options.codexSessionsRoot, now });

  const safeRun = (args) => {
    try {
      return mods.runMemory(args, cwd);
    } catch {
      return null;
    }
  };

  const status = safeRun({ _: ["memory", "status"] }) ?? { enrolled: false, project: null, records: [] };
  const decisions = safeRun({ _: ["memory", "decisions"], all: true, json: true }) ?? { decisions: [] };
  const rotateStatus = safeRun({ _: ["memory", "rotate", "status"] }) ?? { bindings: [], pending: [] };
  const usageReport = safeRun({ _: ["usage", "report"] }) ?? [];
  const promisesJson = safeRun({ _: ["memory", "promises"], all: true, json: true }) ?? [];
  const userSintoniaText = safeRun({ _: ["memory", "sintonia", "show"], user: true }) ?? "";
  const projectSintoniaText = safeRun({ _: ["memory", "sintonia", "show"] }) ?? "";
  const fichaList = safeRun({
    _: ["memory", "ficha", "list"],
    ...(status.enrolled ? {} : { all: true }),
    json: true,
  }) ?? { fichas: [] };
  const inboxList = (() => {
    try {
      return mods.listInbox ? mods.listInbox({ all: false, now }) : { items: [] };
    } catch {
      return { items: [] };
    }
  })();

  const showsById = {};
  for (const rec of status.records ?? []) {
    const shown = safeRun({ _: ["memory", "show", rec.id] });
    if (Array.isArray(shown)) showsById[rec.id] = shown;
  }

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

  const [agyProbe, agyQuota] = await Promise.all([
    options.agyProbe ?? probeAntigravity({
      pathosCli: mods.pathosCli,
      cwd,
      timeoutMs: options.agyTimeoutMs ?? AGY_TIMEOUT_MS,
      runAgyFn: mods.runAgy,
    }),
    options.agyQuota ?? probeAntigravityQuota({
      pathosCli: mods.pathosCli,
      cwd,
      timeoutMs: options.agyQuotaTimeoutMs ?? AGY_QUOTA_TIMEOUT_MS,
      runAgyFn: mods.runAgy,
    }),
  ]);

  return buildModel(
    {
      status,
      decisions,
      showsById,
      rotateStatus,
      usageReport,
      promises: promisesJson,
      userSintoniaText,
      projectSintoniaText,
      fichas: fichaList,
      inbox: inboxList,
      headlightError,
      quotas,
      agyProbe,
      agyQuota,
      claudeProbe,
      codexProbe,
    },
    {
      now,
      timeZone: options.timeZone ?? DEFAULT_TIMEZONE,
      quotaEntries: mods.quotaEntries,
      windowLabel: mods.windowLabel,
      resetLabel: mods.resetLabel,
    }
  );
}
