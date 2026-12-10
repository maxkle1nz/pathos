import { closeSync, fstatSync, openSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  classifySessionState,
  DAY_MS,
  normalizeClaudeTitleCandidate,
  parseLine,
  projectFromCwd,
  readRange,
  readTailLines,
  truncateTitle,
} from "./panorama-tail.mjs";

const HEAD_TITLE_BYTES = 32 * 1024;
const TURN_CLOSE_SUBTYPES = new Set(["turn_duration", "stop_hook_summary"]);
const TURN_CLOSE_REASONS = new Set(["end_turn", "stop_sequence", "max_tokens"]);

function readHeadTitleHints(fd, size) {
  const hints = { customTitle: "", aiTitle: "", summary: "", firstPrompt: "" };
  if (size <= 0) return hints;
  const bytes = Math.min(size, HEAD_TITLE_BYTES);
  const buf = readRange(fd, bytes, 0);
  const partialTail = size > bytes ? buf.lastIndexOf(10) : buf.length;
  const slice = partialTail > 0 ? buf.subarray(0, partialTail) : buf;
  for (const line of slice.toString("utf8").split("\n")) {
    const entry = parseLine(line);
    if (!entry || typeof entry !== "object" || entry.isSidechain === true) continue;
    if (entry.type === "custom-title" && typeof entry.customTitle === "string") {
      const t = truncateTitle(entry.customTitle, 60);
      if (t) hints.customTitle = t;
    } else if (entry.type === "ai-title" && typeof entry.aiTitle === "string") {
      const t = truncateTitle(entry.aiTitle, 60);
      if (t) hints.aiTitle = t;
    } else if (entry.type === "summary" && typeof entry.summary === "string") {
      const t = truncateTitle(entry.summary, 60);
      if (t) hints.summary = t;
    } else if (!hints.firstPrompt && entry.type === "user" && entry.isMeta !== true) {
      const p = normalizeClaudeTitleCandidate(entry.message?.content);
      if (p) hints.firstPrompt = p;
    }
  }
  return hints;
}

function pickValidModel(candidate) {
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed === "<synthetic>") return null;
  return trimmed;
}

function readClaudeSession(file, now, fallbackId) {
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    const lines = readTailLines(fd, stat.size);

    let lastAt = NaN;
    let turnState;
    let cwd = null;
    let model = null;
    let id = fallbackId || "";
    let hasSessionRecord = false;
    let tailCustomTitle = "";
    let tailAiTitle = "";
    let tailSummary = "";
    let tailLastPrompt = "";

    for (const line of lines) {
      const entry = parseLine(line);
      if (!entry || typeof entry !== "object") continue;
      if (entry.isSidechain === true) continue;

      if (entry.type === "custom-title" && typeof entry.customTitle === "string") {
        const t = truncateTitle(entry.customTitle, 60);
        if (t) tailCustomTitle = t;
      } else if (entry.type === "ai-title" && typeof entry.aiTitle === "string") {
        const t = truncateTitle(entry.aiTitle, 60);
        if (t) tailAiTitle = t;
      } else if (entry.type === "summary" && typeof entry.summary === "string") {
        const t = truncateTitle(entry.summary, 60);
        if (t) tailSummary = t;
      } else if (entry.type === "last-prompt" && typeof entry.lastPrompt === "string") {
        const p = normalizeClaudeTitleCandidate(entry.lastPrompt);
        if (p) tailLastPrompt = p;
      }

      const entryId = entry.sessionId ?? entry.session_id;
      if (typeof entryId === "string" && entryId) {
        id = entryId;
        if (typeof entry.type === "string" && entry.type) hasSessionRecord = true;
      }

      if (typeof entry.cwd === "string" && entry.cwd) {
        cwd = entry.cwd;
      }

      if (typeof entry.timestamp === "string") {
        const at = Date.parse(entry.timestamp);
        if (Number.isFinite(at) && at <= now) {
          lastAt = Math.max(Number.isFinite(lastAt) ? lastAt : at, at);
        }
      }

      const msgModel = pickValidModel(entry.message?.model) ?? pickValidModel(entry.requestedModel);
      if (msgModel) {
        model = msgModel;
      } else if (!model && entry.type === "cost-state" && entry.modelUsage && typeof entry.modelUsage === "object") {
        const usageModel = Object.keys(entry.modelUsage).map(pickValidModel).find(Boolean);
        if (usageModel) model = usageModel;
      }

      if (entry.type === "user") {
        turnState = "open";
        if (entry.isMeta !== true) {
          const p = normalizeClaudeTitleCandidate(entry.message?.content);
          if (p) tailLastPrompt = p;
        }
      } else if (entry.type === "api-request" || entry.type === "api-request-shape") {
        turnState = "open";
      } else if (entry.type === "assistant") {
        const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
        const stopReason = entry.message?.stop_reason;
        const hasToolUse = stopReason === "tool_use" || content.some((block) => block?.type === "tool_use");
        const hasText = content.some((block) => block?.type === "text");
        if (hasToolUse) {
          turnState = "open";
        } else if (TURN_CLOSE_REASONS.has(stopReason)) {
          turnState = "closed";
        } else if (stopReason == null) {
          turnState = "open";
        } else if (hasText) {
          turnState = "closed";
        }
      } else if (entry.type === "system" && TURN_CLOSE_SUBTYPES.has(entry.subtype)) {
        turnState = "closed";
      }
    }

    if (!Number.isFinite(lastAt) && hasSessionRecord && Number.isFinite(stat.mtimeMs) && stat.mtimeMs <= now) {
      lastAt = stat.mtimeMs;
    }
    if (typeof id !== "string" || !id) throw new Error("Sessão sem identificação");
    if (!Number.isFinite(lastAt)) throw new Error("Sessão sem evento legível");

    const headHints = readHeadTitleHints(fd, stat.size);
    const title =
      tailCustomTitle ||
      headHints.customTitle ||
      tailAiTitle ||
      headHints.aiTitle ||
      tailSummary ||
      headHints.summary ||
      headHints.firstPrompt ||
      tailLastPrompt ||
      null;

    return {
      id,
      project: projectFromCwd(cwd),
      cwd: typeof cwd === "string" ? cwd : null,
      title,
      model,
      at: lastAt,
      state: classifySessionState({ turnOpen: turnState === "open", lastAt, now }),
    };
  } finally {
    closeSync(fd);
  }
}

export function readClaudeSessions({
  root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects"),
  now = Date.now(),
} = {}) {
  const sessions = new Map();
  let failed = false;
  let projectDirs;

  try {
    if (!statSync(root).isDirectory()) return { sessions: [], failed: true };
    projectDirs = readdirSync(root, { withFileTypes: true });
  } catch {
    return { sessions: [], failed: true };
  }

  for (const dir of projectDirs) {
    if (!dir.isDirectory()) continue;
    const dirPath = join(root, dir.name);
    let entries;
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch (error) {
      if (error.code !== "ENOENT") failed = true;
      continue;
    }

    for (const entry of entries) {
      // Skip subagents/, tool-results/ (directories) and agent-*.jsonl (subagents).
      if (!entry.isFile() || !entry.name.endsWith(".jsonl") || entry.name.startsWith("agent-")) {
        continue;
      }
      const filePath = join(dirPath, entry.name);
      try {
        if (statSync(filePath).mtimeMs < now - DAY_MS) continue;
        const fallbackId = entry.name.slice(0, -".jsonl".length);
        const session = readClaudeSession(filePath, now, fallbackId);
        if (session.at < now - DAY_MS) continue;
        if ((sessions.get(session.id)?.at ?? -Infinity) < session.at) {
          sessions.set(session.id, session);
        }
      } catch {
        failed = true;
      }
    }
  }

  return {
    sessions: [...sessions.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)),
    failed,
  };
}
