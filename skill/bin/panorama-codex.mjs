import { closeSync, fstatSync, openSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  classifySessionState,
  DAY_MS,
  parseLine,
  projectFromCwd,
  readRange,
  readTailLines,
} from "./panorama-tail.mjs";

const MAX_HEADER_BYTES = 256 * 1024;
const QUOTA_FRESH_MS = 30 * 60 * 1000;
const START = new Set(["task_started", "turn_started"]);
const END = new Set(["task_complete", "turn_completed", "turn_aborted"]);
const QUOTA_WINDOWS = new Map([[300, "five_hour"], [10080, "seven_day"]]);

function readQuotaSample(limits, at) {
  if (!limits || (limits.limit_id != null && limits.limit_id !== "codex")) return null;
  const entries = {};
  for (const window of [limits.primary, limits.secondary]) {
    const name = QUOTA_WINDOWS.get(window?.window_minutes);
    if (!name || !Number.isFinite(window.used_percent) || window.used_percent < 0 || window.used_percent > 100) continue;
    entries[name] = {
      usedPercent: window.used_percent,
      windowMinutes: window.window_minutes,
      resetsAt: Number.isFinite(window.resets_at) && window.resets_at > 0 ? window.resets_at : undefined,
      observedAt: at / 1000,
    };
  }
  return Object.keys(entries).length ? { at, entries } : null;
}

function readMetadata(fd, size) {
  let header = Buffer.alloc(0);
  while (header.length < Math.min(size, MAX_HEADER_BYTES)) {
    const limit = Math.min(size, MAX_HEADER_BYTES) - header.length;
    const chunk = readRange(fd, Math.min(8192, limit), header.length);
    const end = chunk.indexOf(10);
    if (end >= 0) {
      const item = parseLine(Buffer.concat([header, chunk.subarray(0, end)]).toString("utf8"));
      if (item?.type === "session_meta" && item.payload) return item.payload;
      break;
    }
    if (!chunk.length) break;
    header = Buffer.concat([header, chunk]);
  }
  throw new Error("Cabeçalho da sessão indisponível");
}

function readSession(file, now) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const meta = readMetadata(fd, size);
    const lines = readTailLines(fd, size);

    let lastAt = NaN;
    let turnState;
    let quotaSample = null;
    let cwd = meta.cwd;
    let model = meta.model;
    const id = meta.session_id ?? meta.id;
    if (typeof id !== "string" || !id) throw new Error("Sessão sem identificação");

    for (const line of lines) {
      const entry = parseLine(line);
      if (!entry || entry.type === "session_meta") continue;
      const at = Date.parse(entry.timestamp);
      if (!Number.isFinite(at) || at > now) continue;
      lastAt = Math.max(Number.isFinite(lastAt) ? lastAt : at, at);
      const payload = entry.payload;
      if (entry.type === "event_msg") {
        if (START.has(payload?.type)) turnState = "open";
        if (END.has(payload?.type)) turnState = "closed";
        if (payload?.type === "token_count") {
          const sample = readQuotaSample(payload.rate_limits, at);
          if (sample && at >= (quotaSample?.at ?? -Infinity)) quotaSample = sample;
        }
      }
      if (entry.type === "turn_context") {
        turnState = "open";
        cwd = payload?.cwd ?? cwd;
        model = payload?.model ?? model;
      }
      if (entry.type === "token_usage_record") model = payload?.model ?? model;
    }

    if (!Number.isFinite(lastAt)) throw new Error("Sessão sem evento legível");
    return {
      id,
      project: projectFromCwd(cwd),
      model: typeof model === "string" ? model : null,
      at: lastAt,
      state: classifySessionState({ turnOpen: turnState === "open", lastAt, now }),
      quotaSample,
    };
  } finally {
    closeSync(fd);
  }
}

function dateFolder(date) {
  return join(String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"));
}

export function readCodexSessions({
  root = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"),
  now = Date.now(),
  quotaFreshMs = QUOTA_FRESH_MS,
} = {}) {
  const today = new Date(now);
  const folders = new Set([dateFolder(today), dateFolder(new Date(now - DAY_MS))]);
  today.setDate(today.getDate() - 1);
  folders.add(dateFolder(today));
  const sessions = new Map();
  let failed = false;
  let latestQuota = null;
  try {
    if (!statSync(root).isDirectory()) return { sessions: [], failed: true };
  } catch {
    return { sessions: [], failed: true };
  }
  for (const folder of folders) {
    const day = join(root, folder);
    let files;
    try {
      files = readdirSync(day, { withFileTypes: true });
    } catch (error) {
      if (error.code !== "ENOENT") failed = true;
      continue;
    }
    for (const file of files) {
      if (!file.isFile() || !/^rollout-.*\.jsonl$/.test(file.name)) continue;
      const path = join(day, file.name);
      try {
        if (statSync(path).mtimeMs < now - DAY_MS) continue;
        const { quotaSample, ...session } = readSession(path, now);
        if (session.at < now - DAY_MS) continue;
        if (quotaSample && quotaSample.at > (latestQuota?.at ?? -Infinity)) latestQuota = quotaSample;
        if ((sessions.get(session.id)?.at ?? -Infinity) < session.at) sessions.set(session.id, session);
      } catch {
        failed = true;
      }
    }
  }
  // Never merge windows from different sessions, because the active login may differ.
  const quota = latestQuota && now - latestQuota.at <= quotaFreshMs
    ? Object.fromEntries(Object.entries(latestQuota.entries).filter(([, window]) =>
        !window.resetsAt || window.resetsAt * 1000 > now))
    : null;
  return { sessions: [...sessions.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)), failed, quota };
}
